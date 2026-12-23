import type { Path } from "effect";

/**
 * The posix path of `absolute` relative to `root` (`""` for the root itself), or `undefined` when it
 * lies outside. Only a `..` segment escapes: a file named `..draft.md` is inside.
 *
 * @internal
 */
export const relativeInside = (path: Path.Path, root: string, absolute: string): string | undefined => {
	const relative = path.relative(root, absolute);
	if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined;
	return relative.split(path.sep).join("/");
};

/**
 * What a path relative to `root` takes in front to be relative to `projectRoot`: `okf/` for a bundle at `okf`, `""` for one
 * at the project root, `undefined` for one that is not inside it.
 *
 * @internal
 */
export const insidePrefix = (path: Path.Path, projectRoot: string, root: string): string | undefined => {
	if (projectRoot === "") return undefined;
	const inside = relativeInside(path, projectRoot, root);
	return inside === undefined || inside === "" ? inside : `${inside}/`;
};
