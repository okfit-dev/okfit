import type { MemoryFileSystemFaults, MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, FileSystem, Layer, Option, Path } from "effect";

/**
 * memfs over `seed` with `faults` registered on the volume, plus the POSIX `Path`. A race test passes a
 * `MemoryFileSystem.interleave` as the fault of the member under test and asserts its `ran`: for a confined read of a
 * file, `open` `at: "before"` is the swap between the loader's link check and the open (the read opens whatever is
 * there), `open` `at: "after"` the swap between the open and the identity compare (the read holds the old file), and
 * `lstat` `at: "before"` the swap before the read's `lstat` of the real path.
 */
export const platformWithFaults = (
	seed: MemoryFileSystemSeed,
	faults: MemoryFileSystemFaults,
): Layer.Layer<FileSystem.FileSystem | Path.Path> =>
	Layer.mergeAll(MemoryFileSystem.layerWith(seed, { faults }), Path.layer);

/** memfs over `seed` with `override(fs)` spread over it: one member answers differently, everything else delegates. */
export const overridePlatform = (
	seed: MemoryFileSystemSeed,
	override: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
): Layer.Layer<FileSystem.FileSystem | Path.Path> =>
	Layer.mergeAll(
		Layer.effect(FileSystem.FileSystem)(
			Effect.map(FileSystem.FileSystem, (fs): FileSystem.FileSystem => ({ ...fs, ...override(fs) })),
		).pipe(Layer.provide(MemoryFileSystem.layerWith(seed))),
		Path.layer,
	);

/**
 * memfs over `seed` where the `open` of a `MemoryFileSystem.special` entry, itself or through a link, waits for ever, as a
 * FIFO nobody writes to does (memfs itself fails it with `ENXIO`). `opened` records each such `open`.
 */
export const hangingSpecials = (
	seed: MemoryFileSystemSeed,
): { readonly layer: Layer.Layer<FileSystem.FileSystem | Path.Path>; readonly opened: ReadonlyArray<string> } => {
	const opened: Array<string> = [];
	const layer = overridePlatform(seed, (fs) => ({
		open: (path, options) =>
			Effect.gen(function* () {
				const info = yield* Effect.option(fs.stat(path));
				if (Option.isNone(info) || info.value.type === "File") return yield* fs.open(path, options);
				opened.push(path);
				return yield* Effect.never;
			}),
	}));
	return { layer, opened };
};
