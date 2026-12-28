import { compositionOf, isIncomplete } from "../plugins/compose.js";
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

/** Whether a plugin the bundle's config declares did not load in a view, whatever kept it out. */
const withholds = ({ entry }: BundleView): boolean => isIncomplete(compositionOf(entry));

/**
 * The view that decides what a bundle is when several folders serve it, out of `views` in the folders' order. Its entry is
 * taken whole: name, config, profile, plugins and project root come from one folder, never from two.
 *
 * @remarks
 * The first view a declared plugin did not load in, else the first whose own bundle it is, else the first. A view without a
 * plugin comes first because that may be a refusal: a project that says `load_plugins = false` or does not trust the checkout
 * keeps the plugins of a bundle it mounts from running, also once the checkout is open as a folder that runs them.
 *
 * @public
 */
export const decidingView = <View extends BundleView>(views: readonly [View, ...ReadonlyArray<View>]): View =>
	views.find(withholds) ?? views.find(({ own }) => own) ?? views[0];
