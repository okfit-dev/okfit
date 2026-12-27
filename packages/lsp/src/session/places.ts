/**
 * Where a directory or a file is on the disk, told by what the disk calls it and not by how a path spells it: two
 * spellings of one directory (another letter case on a disk that finds a name in any, a link on the way) are one place, and
 * on a disk that keeps `A` and `a` apart they are two.
 *
 * @packageDocumentation
 */

import { Effect, FileSystem, Option, Path } from "effect";
import { realSpelling } from "./userFiles.js";

/** Where a directory is. */
export interface Place {
	/** What the disk calls the directory; `undefined` when it is not there. */
	readonly id: string | undefined;
	/** The same for it and every directory above it; those of the nearest one that is there when it is not. */
	readonly over: ReadonlyArray<string>;
}

/** Where a file is, as each path it is known by says. */
export interface FilePlace {
	/** As it is named, with its directory by real path, and the file that a link there leads to when it can be told. */
	readonly spellings: ReadonlyArray<string>;
	/** What the disk calls each directory that holds the file or, for a link, the file it leads to. */
	readonly over: ReadonlyArray<string>;
}

type Services = FileSystem.FileSystem | Path.Path;

/** The device and inode of `target`, or its real path where the platform reports no inode; `undefined` when it is not there. */
const idOf = (target: string): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.stat(target).pipe(
			Effect.flatMap(({ dev, ino }) =>
				Option.isSome(ino) && ino.value !== 0n ? Effect.succeed(`${dev}:${ino.value}`) : fs.realPath(target),
			),
			Effect.orElseSucceed(() => undefined),
		),
	);

/** What the disk calls `real`, a real path, and each directory above it; the ones that are not there are left out. */
const idsOver = (real: string): Effect.Effect<ReadonlyArray<string>, never, Services> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const chain = [real];
		for (let at = real; path.dirname(at) !== at; at = path.dirname(at)) chain.push(path.dirname(at));
		const ids = yield* Effect.forEach(chain, idOf, { concurrency: "unbounded" });
		return ids.filter((id) => id !== undefined);
	});

/** Where `directory` is. */
export const placeOf = (directory: string): Effect.Effect<Place, never, Services> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		// Its own link counts: a mounted directory can be one.
		const real = yield* Effect.catch(fs.realPath(directory), () => realSpelling(directory));
		return { id: yield* idOf(directory), over: yield* idsOver(real) };
	});

/**
 * Where the file at `path` is. A link that dangles or loops, and a file that is not there, are where they are named. Opens
 * nothing.
 */
export const filePlaceOf = (path: string): Effect.Effect<FilePlace, never, Services> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const { dirname } = yield* Path.Path;
		const real = [yield* realSpelling(path), ...Option.toArray(yield* Effect.option(fs.realPath(path)))];
		const over = yield* Effect.forEach(new Set(real.map((file) => dirname(file))), idsOver);
		return { spellings: [...new Set([path, ...real])], over: [...new Set(over.flat())] };
	});
