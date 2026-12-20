import type { MemoryFileSystemFaults, MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, FileSystem, Layer, Path } from "effect";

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
