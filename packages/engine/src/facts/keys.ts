/**
 * The key of a family member that belongs to one file of one root: the root and the bundle-relative file, apart by a
 * character no path holds. Every family keyed by file (the documents' own, and the report's per-concept trust signals)
 * and every family keyed by root and a second name (a root's severity of a code, its migration report under a target)
 * builds, splits and releases its keys through these four, so the format lives in one place.
 *
 * @internal
 */
export const memberKey = (root: string, file: string): string => `${root}\0${file}`;

/** The root of a {@link memberKey} key. @internal */
export const rootOfKey = (key: string): string => key.slice(0, key.indexOf("\0"));

/** The file (or second name) of a {@link memberKey} key. @internal */
export const fileOfKey = (key: string): string => key.slice(key.indexOf("\0") + 1);

/** Whether a {@link memberKey} key belongs to `root`: the prefix holds the separator, so `/a` never claims `/ab`'s. @internal */
export const inRoot = (key: string, root: string): boolean => key.startsWith(`${root}\0`);

/**
 * The id a graph's watch tells a node by: a source's name (a source family's member is `name[key]`), a plain fact's
 * name, and a family member's name and key apart by a character no key holds.
 *
 * @internal
 */
export const nodeId = (node: { readonly name: string; readonly key?: string | undefined }): string =>
	node.key === undefined ? node.name : `${node.name}\0${node.key}`;
