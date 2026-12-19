import { EditDistance } from "@effected/source";
import type { LoadedConcept } from "../../Bundle.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import type { GraphLink, PathField } from "../../Graph.js";

/**
 * The messages and anchor rules of `broken-links`, shared by the lint rule (over the whole graph) and the
 * per-document check (over one document's edges), so the two cannot drift.
 */

/** The closest slug within max(2, ⌊|fragment| / 3⌋) edits, ties to the earliest heading; else undefined. */
const nearestSlug = (fragment: string, slugs: ReadonlyArray<string>): string | undefined =>
	EditDistance.suggest(fragment, slugs, { maxDistance: Math.max(2, Math.floor(fragment.length / 3)) })[0];

const candidateHint = (fragment: string, slugs: ReadonlyArray<string>): string => {
	if (slugs.length === 0) return "it has no headings";
	const near = nearestSlug(fragment, slugs);
	if (near !== undefined) return `did you mean "#${near}"?`;
	const shown = slugs
		.slice(0, 5)
		.map((slug) => `#${slug}`)
		.join(", ");
	return slugs.length > 5 ? `its headings: ${shown} (+${slugs.length - 5} more)` : `its headings: ${shown}`;
};

const fragmentOf = (raw: string): string | undefined => {
	const hash = raw.indexOf("#");
	if (hash < 0) return undefined;
	const fragment = raw.slice(hash + 1).split("?")[0] ?? "";
	try {
		return decodeURIComponent(fragment);
	} catch {
		return fragment;
	}
};

/** The message of a link whose target does not exist in the bundle. */
export const danglingMessage = (raw: string): string => `Link target "${raw}" does not exist in the bundle`;

/**
 * Issue #69: the message of a target file that exists but no longer carries the linked heading, or `undefined`
 * when `raw` has no fragment or `slugs` holds it. `label` names a path field (`sources[].resource`) in place of
 * "Link target".
 */
export const anchorMessage = (raw: string, slugs: ReadonlyArray<string>, label = "Link target"): string | undefined => {
	const fragment = fragmentOf(raw);
	if (fragment === undefined || fragment === "" || slugs.includes(fragment)) return undefined;
	return `${label} "${raw}" exists but has no heading "#${fragment}"; ${candidateHint(fragment, slugs)}`;
};

/**
 * Whether an edge's `#fragment` is checked against its target. OKF 0.3 6: links and path fields refer to files
 * with the same rules, so a path field's fragment is checked like a body link's. A replacement that is the concept
 * itself is `superseded-by-unresolved`'s report, not an anchor miss.
 */
export const isAnchorChecked = (link: GraphLink): boolean => {
	const { source, field } = link.data;
	if (source !== "body" && field === undefined) return false;
	return !(field === "superseded_by" && link.to === link.from);
};

/** How an anchor message names the edge's path field; `undefined` for a body link. */
export const anchorLabel = (field: PathField | undefined): string | undefined =>
	field === undefined ? undefined : field === "sources.resource" ? "sources[].resource" : field;

/**
 * A self-anchor (`[x](#heading)`) resolves to `self` and never becomes an edge (D-25), so it is read off the
 * document: each one whose heading the document lacks, with its range.
 */
export const selfAnchorFindings = (
	concept: LoadedConcept,
): ReadonlyArray<{ readonly message: string; readonly position: DiagnosticRange }> => {
	const anchors = concept.document.links.flatMap((link) =>
		link.url?.startsWith("#") === true && link.node.type !== "linkReference"
			? [{ url: link.url, position: link.node.position }]
			: [],
	);
	// `headingSlugs` is computed once per document and kept with it; a document with no self-anchor never asks for it.
	const slugs = anchors.length === 0 ? [] : concept.document.headingSlugs;
	return anchors.flatMap(({ url, position: { start, end } }) => {
		const message = anchorMessage(url, slugs);
		return message === undefined
			? []
			: [
					{
						message,
						position: DiagnosticRange.fromDocument(concept.document, start.offset, end.offset - start.offset),
					},
				];
	});
};
