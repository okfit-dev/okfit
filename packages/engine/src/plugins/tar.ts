import { Effect, Stream } from "effect";
import { Tar } from "effect/encoding";
import { LoadStop } from "./moduleFile.js";
import { RECORD_FILE } from "./pluginCache.js";

// What a package's archive holds. Core's decoder reads the format, and this says what of it a package may be. No `tar` program
// reads an archive: each guesses at formats and at names in its own way, so what was measured here would not be what it unpacks.

/** What of an archive is taken at most. @internal */
export interface UnpackLimits {
	/** The bytes of all files together. */
	readonly files: number;
	/** The files, and the directories they are in. */
	readonly entries: number;
}

/** That the package's files are not where npm puts them. */
const NO_PACKAGE_DIRECTORY =
	"the archive does not hold its files in a directory `package/`, as one that npm packs does";

const DAMAGED = "the archive is damaged, or is no tar archive";

const TOO_MANY = "the package holds too many files";

/** The longest name, in characters: no disk takes a longer path. */
const MAX_NAME = 1024;

/** The longest part of a name between two slashes, in bytes: no disk takes a longer one. */
const MAX_PART = 255;

/**
 * How many pax records may be in force for one entry; a package manager writes a handful. The decoder keeps every record of a
 * global header and copies them all for each entry, so an archive with many of both would take minutes.
 */
const MAX_RECORDS = 64;

/** What no part of a name may hold: a separator or a stream of Windows, a control character, or a byte that is no UTF-8. */
const NOT_PLAIN = /[\\:\p{Cc}\uFFFD]/u;

/** A name as a disk that ignores case and Unicode form compares it. */
const folded = (name: string): string =>
	// Upper case alone leaves a few capitals apart from their small letters, U+1E9E among them.
	name.normalize("NFD").toLowerCase().toUpperCase().normalize("NFD");

const RECORD = folded(RECORD_FILE);

const stop = (message: string) => new LoadStop({ message });

/** The path of an entry in its package, empty for the package's own directory. */
const nameOf = ({ path, type }: Tar.Header) => {
	const bare = path.replace(/^(?:\.\/)+/u, "");
	const inside = type === "Directory" && !bare.endsWith("/") ? `${bare}/` : bare;
	if (!inside.startsWith("package/")) return Effect.fail(stop(NO_PACKAGE_DIRECTORY));
	const name = inside.slice("package/".length, type === "Directory" ? -1 : undefined);
	if (inside === "package/" && type === "Directory") return Effect.succeed("");
	const plain =
		name.length <= MAX_NAME &&
		!NOT_PLAIN.test(name) &&
		name
			.split("/")
			.every((part) => part !== "" && part !== "." && part !== ".." && Buffer.byteLength(part) <= MAX_PART);
	return plain
		? Effect.succeed(name)
		: Effect.fail(stop(`the archive holds a name okfit does not unpack: ${JSON.stringify(name.slice(0, 80))}`));
};

/** Every name of the package so far. `take` says whether `name` may be one more, with the directories it is in. */
const makeNames = () => {
	const taken = new Map<string, { readonly name: string; readonly directory: boolean }>();
	const take = (name: string, directory: boolean): boolean => {
		const key = folded(name);
		const known = taken.get(key);
		// The directories a known directory is in are known too.
		if (known !== undefined) return directory && known.directory && known.name === name;
		taken.set(key, { name, directory });
		const end = name.lastIndexOf("/");
		return end < 0 || take(name.slice(0, end), true);
	};
	return { take, count: () => taken.size };
};

/**
 * The files of a package, by their paths in it, from the bytes of its tar archive. Anything that is not a plain file or a
 * directory of `package/` refuses the whole package, and so does what is over a limit, before it is read. A file named as
 * okfit's own record, or in a directory named so, is left out.
 *
 * @internal
 */
export const unpack = (
	archive: Stream.Stream<Uint8Array, LoadStop>,
	limits: UnpackLimits,
): Effect.Effect<ReadonlyArray<readonly [string, Uint8Array]>, LoadStop> =>
	Effect.gen(function* () {
		const files: Array<readonly [string, Uint8Array]> = [];
		const names = makeNames();
		let total = 0;
		let entries = 0;
		yield* archive.pipe(
			Stream.pipeThroughChannel(Tar.decode()),
			Stream.runForEach(({ header, body }) =>
				Effect.gen(function* () {
					entries += 1;
					if (Object.keys(header.pax).length > MAX_RECORDS) return yield* stop("the archive's headers hold too much");
					if (header.type !== "File" && header.type !== "Directory") {
						return yield* stop("the archive holds a link or a special file, which okfit does not unpack");
					}
					const name = yield* nameOf(header);
					if (name !== "" && !names.take(name, header.type === "Directory")) {
						return yield* stop("the archive gives one name twice, or gives two that some disks take for one");
					}
					if (Math.max(entries, names.count()) > limits.entries) return yield* stop(TOO_MANY);
					if (header.type === "Directory") return;
					total += header.size;
					if (total > limits.files) return yield* stop(`the package is larger than ${limits.files} bytes`);
					const bytes = new Uint8Array(header.size);
					let at = 0;
					yield* Stream.runForEach(body, (part) =>
						Effect.sync(() => {
							bytes.set(part, at);
							at += part.length;
						}),
					);
					if (folded(name).split("/", 1)[0] !== RECORD) files.push([name, bytes]);
				}),
			),
		);
		if (entries === 0) return yield* stop(NO_PACKAGE_DIRECTORY);
		return files;
	}).pipe(
		Effect.catchTag("TarError", ({ kind }) =>
			Effect.fail(
				stop(kind === "Unsupported" ? "the archive holds a sparse file, which okfit does not unpack" : DAMAGED),
			),
		),
	);
