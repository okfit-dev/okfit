import type { BundleEntry } from "./set.js";

/**
 * What one project folder sees of a bundle that several folders serve: the entry of its own set, and whether the bundle is
 * that folder's own.
 *
 * @public
 */
export interface BundleView {
	readonly entry: BundleEntry;
	readonly own: boolean;
}

/**
 * The view that decides what a bundle is when several folders serve it, out of `views` in the folders' order. Its entry is
 * taken whole: name, config, profile, code state and project root come from one folder, never from two.
 *
 * @remarks
 * The first view that holds the code of the bundle's profile (`entry.held`), else the first whose own bundle it is, else the
 * first. A hold comes first because it is a refusal: a project that says `allow_code = false`, does not trust the checkout or
 * has no grant keeps the code of a bundle it mounts from running, also once the checkout is open as a folder that allows it.
 * A profile with no code is held by nobody, so there the first rule never applies.
 *
 * @public
 */
export const decidingView = <View extends BundleView>(views: readonly [View, ...ReadonlyArray<View>]): View =>
	views.find(({ entry }) => entry.held !== undefined) ?? views.find(({ own }) => own) ?? views[0];
