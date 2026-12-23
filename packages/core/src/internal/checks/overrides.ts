import { GlobSet } from "@effected/glob";
import { Result } from "effect";
import type { BundleLayout, OverrideSelectors } from "../../Facts.js";
import { named, shown } from "../unsafeText.js";
import type { Located } from "./located.js";
import { indexPathOf } from "./missingIndex.js";

/**
 * `override-unmatched`: one finding per glob of an override's `files` that matches no file of the bundle, in the order of
 * the entries and of their globs, and one for an override with neither `files` nor `kinds`. A `!` entry only leaves files
 * out, so it is not judged, and a glob is judged alone: one whose files an exclusion takes is not reported. An `index.md`
 * that a directory owes counts as a file, since `missing-index` reports at its path. A glob that does not compile (decode
 * refuses it) matches nothing. In a project that lints files outside its bundles only a glob written under the bundle's own
 * directory is judged: any other may be for one of those files. The globs are the config's text, so a message shows their hidden characters as markers.
 */
export const overrideUnmatchedFindings = (
	overrides: OverrideSelectors,
	layout: BundleLayout,
): ReadonlyArray<Located> => {
	const paths = [...new Set([...layout.files, ...[...layout.indexDirs].map(indexPathOf)])].map(
		(path) => `${overrides.prefix}${path}`,
	);
	const matchesNone = (glob: string): boolean => {
		// The set `selectsFile` asks, of one member, so a glob matches here what it selects there.
		const set = Result.getOrUndefined(GlobSet.compileResult([glob]));
		return set === undefined || !paths.some((path) => set.matches(path));
	};
	const judged = (glob: string): boolean =>
		!glob.startsWith("!") && (overrides.repository !== true || glob.startsWith(overrides.prefix));
	return overrides.entries.flatMap(({ id, files, kinds }) => {
		const table = `[overrides.${named(id)}]`;
		if (files === undefined) {
			return kinds === undefined
				? [{ range: undefined, message: `${table} has neither files nor kinds, so it applies to no file` }]
				: [];
		}
		return files
			.filter((glob) => judged(glob) && matchesNone(glob))
			.map((glob) => ({
				range: undefined,
				message: `${table}: ${shown(glob)} in files matches no file of the bundle`,
			}));
	});
};
