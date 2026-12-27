import { Effect, FileSystem, Path } from "effect";
import { CONFIG_READ_LIMIT } from "./window.js";

/**
 * The files outside every project that decide how each project is judged: the user's profile-code grants file and the user
 * and system config files.
 *
 * @internal
 */
export interface UserFiles {
	/** The files as they were named, there or not: what a client is asked to watch. */
	readonly paths: ReadonlyArray<string>;
	/** Whether `path` is one of them, as it was named or by the real path of its directory. */
	readonly has: (path: string) => boolean;
}

/**
 * `file` with its directory by real path. A link at the file itself is not followed, and where a directory is not there,
 * its nearest parent that is there is the one asked.
 *
 * @internal
 */
export const realSpelling = (file: string): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const realDirectory = (directory: string): Effect.Effect<string> =>
			fs.realPath(directory).pipe(
				Effect.catch(() => {
					const above = path.dirname(directory);
					return above === directory
						? Effect.succeed(directory)
						: Effect.map(realDirectory(above), (real) => path.join(real, path.basename(directory)));
				}),
			);
		return path.join(yield* realDirectory(path.dirname(file)), path.basename(file));
	});

/**
 * {@link UserFiles} over `files`. The real path of each file's directory is asked once, here, so the answer to an event
 * reads nothing: a client may report a file below a symbolic link (a linked data directory) by its real path.
 *
 * @internal
 */
export const makeUserFiles = (
	files: ReadonlyArray<string>,
): Effect.Effect<UserFiles, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const named = files.map((file) => path.resolve(file));
		const real = yield* Effect.forEach(named, realSpelling, { concurrency: "unbounded" }).pipe(
			// A home directory that does not answer keeps the files as they are named, and the server starts.
			Effect.timeoutOrElse({ duration: CONFIG_READ_LIMIT, orElse: () => Effect.succeed(named) }),
		);
		const known = new Set([...named, ...real]);
		return { paths: named, has: (candidate) => known.has(path.resolve(candidate)) };
	});
