/**
 * A `when` for `MemoryFileSystem.interleave` that matches only the `nth` (1-based) call naming `path`, counted from the
 * moment the predicate is built. For a path the bundle load opens before the read under test does: the load's `open` is
 * the first and the confined read's the second. A test asserts the interleave's `ran`, so a count that is off by one
 * fails rather than staging nothing.
 */
export const nthCall = (path: string, nth: number): ((paths: ReadonlyArray<string>) => boolean) => {
	let calls = 0;
	return (paths) => paths.includes(path) && ++calls === nth;
};
