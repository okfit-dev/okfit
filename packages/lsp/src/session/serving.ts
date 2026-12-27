/**
 * Which workspace folder decides what a bundle root is, when several serve it: the rule the registry's handles and the
 * `okfit/bundles` rows share, so that neither depends on the folder that happened to resolve first or last.
 *
 * @packageDocumentation
 */

import type { BundleEntry, BundleSet, BundleView } from "@okfit/engine";
import { decidingView } from "@okfit/engine";
import { Option } from "effect";

/** What a workspace folder resolved a root to: its entry, and whether the bundle is that folder's own. */
export interface Seen extends BundleView {
	readonly folder: string;
}

/** What makes a root read-only. */
export interface ReadOnlyLimit {
	/** The entry that has it read-only, with its own reason. */
	readonly entry: BundleEntry;
	/**
	 * The workspace folder the entry is of, when its config does not load: the entry is then of its last config that did.
	 * `undefined` for a folder that loads.
	 */
	readonly unloaded: string | undefined;
}

/** What the workspace's folders say of a root whether or not they serve it: it narrows what the root is, and nothing else. */
export interface Declared {
	readonly limit: ReadOnlyLimit | undefined;
	/** Whether any of them mounts it, so its text is another repository's there. */
	readonly mounted: boolean;
}

/** What a root is for all the folders that serve it at once. */
export interface Serving {
	/** The folder whose entry is taken, whole, by the rule the engine validates the root by ({@link decidingView}). */
	readonly decides: Seen;
	/** The narrowest access any of them sees. */
	readonly access: "read" | "read-write";
	/** Whether it is the own bundle of every one of them, and no other folder mounts it: there it is another repository's text. */
	readonly own: boolean;
	/**
	 * What makes it read-only: the deciding folder's entry when that is, else the first that is, else what a folder that does
	 * not serve it declares. `undefined` while the access is `read-write`.
	 */
	readonly limit: ReadOnlyLimit | undefined;
}

/** Whether `entry` is the project's own bundle in `set`. */
export const isOwn = (set: BundleSet, entry: BundleEntry): boolean =>
	Option.isSome(set.own) && set.own.value.root === entry.root;

/** What `folder` sees of `entry`, an entry of its `set`. */
export const seenIn = (folder: string, set: BundleSet, entry: BundleEntry): Seen => ({
	folder,
	entry,
	own: isOwn(set, entry),
});

/**
 * What the root is for `seen`, the folders that serve it, in workspace folder order; there is at least one. `declared` is
 * what every folder says of it: it narrows the access and the ownership, and never decides.
 */
export const servingOf = (seen: readonly [Seen, ...ReadonlyArray<Seen>], declared: Declared): Serving => {
	const decides = decidingView(seen);
	const readOnly = [decides, ...seen].find(({ entry }) => entry.access === "read");
	const limit = readOnly === undefined ? declared.limit : { entry: readOnly.entry, unloaded: undefined };
	return {
		decides,
		access: limit === undefined ? "read-write" : "read",
		own: !declared.mounted && seen.every(({ own }) => own),
		limit,
	};
};
