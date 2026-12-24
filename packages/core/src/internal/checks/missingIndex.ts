import type { BundleLayout } from "../../Facts.js";
import { named } from "../unsafeText.js";
import type { Located } from "./located.js";

/** One `missing-index` finding: the `index.md` path that is owed and the message. */
export interface MissingIndexFinding extends Located {
	readonly file: string;
}

/** The path of the `index.md` of `dir`, `""` for the bundle root. */
export const indexPathOf = (dir: string): string => (dir === "" ? "index.md" : `${dir}/index.md`);

/**
 * `missing-index`, shared by the lint rule and the bundle-scope check: each directory that owes an `index.md`
 * (`layout.indexDirs`, sorted) whose index is not among the walked files. An `index.md` that is in the bundle but did not
 * load (unclosed or unparseable frontmatter) is not missing: its own error reports it, and a second "has no index.md"
 * would be false (#512). One that changed under the read was refused (`read-changed`) and left out of the files:
 * transient, and that diagnostic is the only report. One that is a FIFO, a socket or a device is `walk-unreadable`, the same way.
 */
export const missingIndexFindings = (layout: BundleLayout): ReadonlyArray<MissingIndexFinding> => {
	const files = new Set(layout.files);
	return [...layout.indexDirs].flatMap((dir) => {
		const file = indexPathOf(dir);
		if (files.has(file) || layout.readChangedIndexes.has(file)) return [];
		return [{ file, range: undefined, message: `Directory "${dir === "" ? "." : named(dir)}" has no index.md` }];
	});
};
