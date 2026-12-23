import { basename } from "node:path";
import { plainLine } from "../plain-label.js";
import type { BundleSummary, ConceptsResult, DeclaredBundle } from "./wire.js";

/** The bundle's name in the config; its directory's for a server that does not send one. */
export const bundleNameOf = (bundle: Pick<BundleSummary, "root" | "name">): string =>
	bundle.name ?? basename(bundle.root);

/**
 * Why `bundle` is read-only, in the server's words when `row` carries them; `undefined` when it can be edited. Read-only
 * when either answer says so: the two are asked one after the other and can disagree for a moment.
 */
export const readOnlyReasonOf = (
	bundle: BundleSummary | undefined,
	row: DeclaredBundle | undefined,
): string | undefined => {
	if (bundle?.access !== "read" && row?.access !== "read") return undefined;
	const name = row?.name ?? (bundle === undefined ? "" : bundleNameOf(bundle));
	return plainLine(row?.readOnlyReason ?? `Bundle "${name}" is read-only.`);
};

/**
 * {@link readOnlyReasonOf} for the innermost loaded bundle that holds `documentUri`; `undefined` when none does. `normalize`
 * puts a URI in the one spelling the two sides are compared in (`vscode.Uri.parse(uri).toString()` in the extension).
 */
export const readOnlyReasonFor = (
	result: ConceptsResult,
	rows: ReadonlyArray<DeclaredBundle> | undefined,
	documentUri: string,
	normalize: (uri: string) => string,
): string | undefined => {
	const target = normalize(documentUri);
	const [owner] = result.bundles
		.filter((bundle) => target.startsWith(`${normalize(bundle.rootUri)}/`))
		.sort((a, b) => b.root.length - a.root.length);
	return owner === undefined
		? undefined
		: readOnlyReasonOf(
				owner,
				rows?.find((row) => row.root === owner.root),
			);
};
