import { win32 } from "node:path";
import { ResponseBody } from "@effected/http";
import { registryHost } from "@effected/npm";
import { Context, Effect, Path, Stream } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { untrustedLine } from "../render/plainLine.js";
import { LoadStop, MAX_MODULE_BYTES } from "./moduleFile.js";

// What stands between the kit's npm client and a registry nobody vouches for: how much is read, how much is unpacked, and
// which program unpacks it. Only `download.ts` loads this module.

const MIB = 1024 * 1024;

/** The most one package may cost, in bytes. A reference so that a test can make them small. @internal */
export const DownloadLimits = Context.Reference<{
	/** What the registry says of a version. */
	readonly metadata: number;
	/** The archive as it is sent. */
	readonly archive: number;
	/** The archive once it is inflated: its files, and what `tar` adds to each. */
	readonly inflated: number;
	/** The files of the package: a plugin is a few modules, and all of it is read into memory. */
	readonly files: number;
	/** The record of the copy, which lists every file. */
	readonly record: number;
}>("okfit/PluginDownloadLimits", {
	defaultValue: () => ({
		metadata: 4 * MIB,
		archive: 32 * MIB,
		inflated: 80 * MIB,
		files: 64 * MIB,
		record: MAX_MODULE_BYTES,
	}),
});

const stop = (message: string) => new LoadStop({ message });

/** The host of a URL, and nothing else of it: its user part and its query may hold a credential. @internal */
export const hostOf = (url: string): string => untrustedLine(registryHost(url));

/** That the package's files are not where npm puts them. @internal */
export const NO_PACKAGE_DIRECTORY =
	"the archive does not hold its files in a directory `package/`, as one that npm packs does";

const BLOCK = 512;

/** What the first entry of an npm archive is called: something of `package/`, or a header `tar` writes before that. */
const FIRST_ENTRY = /^(?:\.\/)*(?:package(?:\/|$)|pax_global_header$|@?PaxHeader|@LongLink)/u;

/**
 * Whether `block` starts a tar whose first entry is a package's. The `tar` of macOS and of Windows guesses what an archive
 * is, and unpacks a gzip inside a gzip and other formats too, which nothing here has measured: only what is a tar by its
 * magic and its checksum, and starts with no other format's magic, is given to it.
 */
const startsPackage = (block: Uint8Array): boolean => {
	const field = (at: number, length: number) => {
		const text = String.fromCharCode(...block.subarray(at, at + length));
		const end = text.indexOf("\0");
		return end < 0 ? text : text.slice(0, end);
	};
	const name = field(0, 100);
	const prefix = field(345, 155);
	const plain = /^[\x20-\x7e]+$/u.test(name) && block.subarray(name.length, 100).every((byte) => byte === 0);
	const sum = block.reduce((total, byte, at) => total + (at >= 148 && at < 156 ? 0x20 : byte), 0);
	return (
		plain &&
		!/^(?:BZh|begin |LRZI|GRZip)/u.test(name) &&
		field(257, 5) === "ustar" &&
		Number.parseInt(field(148, 8).trim(), 8) === sum &&
		(FIRST_ENTRY.test(name) || FIRST_ENTRY.test(`${prefix}/${name}`))
	);
};

/** That an archive is a gzip of a package's tar that is at most `max` bytes. Nothing is written, and none of it is kept. */
const checkArchive = (bytes: Uint8Array<ArrayBuffer>, max: number) =>
	Effect.gen(function* () {
		const block = new Uint8Array(BLOCK);
		let total = 0;
		yield* Stream.fromReadableStream({
			evaluate: () => new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
			onError: () => stop("the archive is damaged, or is not a gzip archive"),
		}).pipe(
			Stream.limitBytes(max, () => Stream.fail(stop(`the archive unpacks to more than ${max} bytes`))),
			Stream.runForEach((chunk) =>
				Effect.sync(() => {
					if (total < BLOCK) block.set(chunk.subarray(0, BLOCK - total), total);
					total += chunk.length;
				}),
			),
		);
		if (!startsPackage(block)) return yield* stop(NO_PACKAGE_DIRECTORY);
	});

/**
 * `client` with every body read whole and at most `max` bytes of it, and then judged. The kit's errors have no place for why
 * a body was refused, so `refused` is told. The body of an answer that is no success is not read.
 */
const boundedClient = (
	client: HttpClient.HttpClient,
	max: number,
	what: string,
	judge: (bytes: Uint8Array<ArrayBuffer>) => Effect.Effect<void, LoadStop>,
	refused: (why: LoadStop) => void,
): HttpClient.HttpClient =>
	HttpClient.transform(client, (answer, request) =>
		Effect.gen(function* () {
			const response = yield* answer;
			const { status, headers } = response;
			if (status < 200 || status > 299) {
				return HttpClientResponse.fromWeb(request, new Response(null, { status, headers }));
			}
			const bytes = yield* ResponseBody.readLimited(response, { maxBytes: max }).pipe(
				Effect.catchTag("HttpBodyTooLargeError", () =>
					Effect.fail(stop(`${hostOf(request.url)} sent ${what} larger than ${max} bytes`)),
				),
				Effect.map((read) => new Uint8Array(read)),
				Effect.tap(judge),
				Effect.catchTag("LoadStop", (why) => {
					refused(why);
					const reason = new HttpClientError.TransportError({ request, description: why.message });
					return Effect.fail(new HttpClientError.HttpClientError({ reason }));
				}),
			);
			return HttpClientResponse.fromWeb(request, new Response(bytes, { status, headers }));
		}),
	);

/** The clients for one package, and why the last body was refused, when one was. @internal */
export const boundedClients = (client: HttpClient.HttpClient) =>
	Effect.map(DownloadLimits, ({ metadata, archive, inflated }) => {
		let why: LoadStop | undefined;
		const refused = (found: LoadStop) => {
			why = found;
		};
		return {
			metadata: boundedClient(client, metadata, "a description of the package", () => Effect.void, refused),
			archive: boundedClient(client, archive, "an archive", (bytes) => checkArchive(bytes, inflated), refused),
			refusal: () => why,
		};
	});

/**
 * The program that unpacks an archive. Windows looks for a bare name in the working directory before `PATH`, and that
 * directory is a repository somebody else may have written; another `tar` on `PATH` may take `C:\` for a host. So the one
 * Windows comes with is named by its whole path.
 *
 * @internal
 */
export const tarProgram = (env: Readonly<Record<string, string | undefined>>, windows: boolean): string => {
	if (!windows) return "tar";
	// Windows reads a variable's name in any case; a copy of its environment does not.
	const root = Object.entries(env).find(([name]) => name.toLowerCase() === "systemroot")?.[1] ?? "";
	return win32.join(/^[A-Za-z]:[\\/]/u.test(root) ? root : "C:\\Windows", "System32", "tar.exe");
};

/** The spawner for the kit, which runs `tar` by its bare name: {@link tarProgram} is what runs. @internal */
export const tarSpawner = (env: Readonly<Record<string, string | undefined>>) =>
	Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
		const program = tarProgram(env, (yield* Path.Path).sep === win32.sep);
		return ChildProcessSpawner.make((command) =>
			spawner.spawn(
				command._tag === "StandardCommand" && command.command === "tar"
					? ChildProcess.make(program, command.args, command.options)
					: command,
			),
		);
	});
