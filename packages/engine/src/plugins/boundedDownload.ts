import { ResponseBody } from "@effected/http";
import type { PublishedVersion, TarballError } from "@effected/npm";
import { PackageTarball, registryHost } from "@effected/npm";
import { Context, Effect, Layer, PlatformError, Stream } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { untrustedLine } from "../render/plainLine.js";
import { LoadStop, MAX_MODULE_BYTES } from "./moduleFile.js";

// What stands between the kit's npm client and a registry nobody vouches for: how much is read, and how much is inflated. Only
// `download.ts` loads this module.

const MIB = 1024 * 1024;

/** The most one package may cost, in bytes. A reference so that a test can make them small. @internal */
export const DownloadLimits = Context.Reference<{
	/** What the registry says of a version: some answer with all they know of the package, whatever version was asked for. */
	readonly metadata: number;
	/** The archive as it is sent. */
	readonly archive: number;
	/** The archive once it is inflated: its files, and the headers between them. */
	readonly inflated: number;
	/** The files of the package: a plugin is a few modules, and all of it is held in memory. */
	readonly files: number;
	/** How many files and directories the package may have. */
	readonly entries: number;
	/** The record of the copy, which lists every file. */
	readonly record: number;
}>("okfit/PluginDownloadLimits", {
	defaultValue: () => ({
		metadata: 32 * MIB,
		archive: 32 * MIB,
		inflated: 80 * MIB,
		files: 64 * MIB,
		entries: 20_000,
		record: MAX_MODULE_BYTES,
	}),
});

const stop = (message: string) => new LoadStop({ message });

/** The host of a URL, and nothing else of it: its user part and its query may hold a credential. @internal */
export const hostOf = (url: string): string => untrustedLine(registryHost(url));

/**
 * `client` with every body read whole and at most `max` bytes of it. `read` is the last one, or why it was refused, for which
 * the kit's errors have no place. The body of an answer that is no success is not read.
 *
 * @internal
 */
export const boundedClient = (client: HttpClient.HttpClient, max: number, what: string) => {
	let last: Uint8Array<ArrayBuffer> | LoadStop | undefined;
	const bounded = HttpClient.transform(client, (answer, request) =>
		Effect.gen(function* () {
			const response = yield* answer;
			const { status, headers } = response;
			if (status < 200 || status > 299) {
				return HttpClientResponse.fromWeb(request, new Response(null, { status, headers }));
			}
			const bytes = yield* ResponseBody.readLimited(response, { maxBytes: max }).pipe(
				Effect.catchTag("HttpBodyTooLargeError", () => {
					const why = stop(`${hostOf(request.url)} sent ${what} larger than ${max} bytes`);
					last = why;
					const reason = new HttpClientError.TransportError({ request, description: why.message });
					return Effect.fail(new HttpClientError.HttpClientError({ reason }));
				}),
			);
			last = new Uint8Array(bytes);
			return HttpClientResponse.fromWeb(request, new Response(last, { status, headers }));
		}),
	);
	return { client: bounded, read: () => last };
};

/**
 * The archive of a published version, once its bytes have the hash the registry gives: the caller must have seen that there is
 * one worth checking. The credential, the redirects and the hash are the kit's own `PackageTarball`, which can only end by
 * running `tar`. It does so when the hash is right and not before, so the program it is given here runs nothing and says that
 * the moment has come, and the bytes that were hashed are the answer.
 *
 * @internal
 */
export const verifiedArchive = (
	client: HttpClient.HttpClient,
	published: PublishedVersion,
	credentials: NonNullable<Parameters<PackageTarball["Service"]["extract"]>[1]>["credentials"],
) =>
	Effect.gen(function* () {
		const archive = boundedClient(client, (yield* DownloadLimits).archive, "an archive");
		let verified = false;
		const nothing = ChildProcessSpawner.make(() =>
			Effect.suspend(() => {
				verified = true;
				return Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "tar", method: "spawn" }));
			}),
		);
		const services = yield* Layer.build(
			Layer.provide(PackageTarball.layer, [
				Layer.succeed(HttpClient.HttpClient, archive.client),
				Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, nothing),
			]),
		);
		return yield* Context.get(services, PackageTarball)
			.extract(published, credentials === undefined ? {} : { credentials })
			.pipe(
				Effect.matchEffect({
					onFailure: (error): Effect.Effect<Uint8Array<ArrayBuffer>, LoadStop | TarballError> => {
						const read = archive.read();
						if (read instanceof LoadStop) return Effect.fail(read);
						return verified && read !== undefined ? Effect.succeed(read) : Effect.fail(error);
					},
					// It cannot say that it unpacked anything: no program ran.
					onSuccess: () => Effect.fail(stop("the archive could not be read")),
				}),
			);
	}).pipe(Effect.scoped);

/** The bytes of a gzip archive inflated, at most `max` of them. @internal */
export const inflated = (bytes: Uint8Array<ArrayBuffer>, max: number): Stream.Stream<Uint8Array, LoadStop> =>
	Stream.fromReadableStream({
		evaluate: () => new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
		onError: () => stop("the archive is damaged, or is not a gzip archive"),
	}).pipe(Stream.limitBytes(max, () => Stream.fail(stop(`the archive unpacks to more than ${max} bytes`))));
