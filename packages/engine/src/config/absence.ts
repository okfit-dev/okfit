import { Option } from "effect";
import { PROJECT_CONFIG_LIST } from "./projectBundle.js";
import type { BundleEntry } from "./set.js";

/**
 * Why `entry` is not mounted, as one clause to put after "not mounted: "; `undefined` for a bundle in any other state.
 * The one wording every front end uses.
 *
 * @public
 */
export const absenceOf = (entry: BundleEntry): string | undefined => {
	const checkout = Option.getOrUndefined(entry.checkout);
	switch (entry.absence) {
		case undefined:
			return undefined;
		case "absent":
			return "nothing is at its path";
		case "empty":
			return "its directory is empty";
		case "no-config":
			return checkout === undefined
				? "its directory holds no okfit.toml"
				: `its directory holds no okfit.toml, and no config of checkout "${checkout}" names it (looked for ${PROJECT_CONFIG_LIST})`;
		case "not-discovered":
			return `the okfit.toml of checkout "${checkout ?? entry.name}" does not discover it`;
	}
};
