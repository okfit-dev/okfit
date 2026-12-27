import { UntrustedText } from "@effected/kit";
import type { LoadedConcept } from "@okfit/core";
import type { CitedState } from "@okfit/engine";
import { ConceptSummary as EngineConceptSummary, toConceptSummary as engineSummary } from "@okfit/engine";

import type { ConceptSignal } from "@okfit/profiles";

/**
 * The summary every list-like tool result carries. Defined in `@okfit/engine` so the CLI's `query` command and these
 * tools share one shape.
 *
 * @public
 */
export const ConceptSummary = EngineConceptSummary;
/** @public */
export type ConceptSummary = typeof ConceptSummary.Type;

/**
 * A concept's tags as an agent passes them back to the `tags` filter: each stripped of line breaks, controls, bidi and
 * TAG characters, and a tag listed once however many written tags give it: two tags that clean to one name, and a tag
 * a concept writes twice as it is (`["a", "a"]` comes back as `["a"]`), since the set cannot tell them apart.
 *
 * @internal
 */
export const cleanTags = (tags: ReadonlyArray<string>): string[] => [
	...new Set(tags.map((tag) => UntrustedText.verbatim(tag))),
];

/**
 * The engine's projection of one loaded concept, with `id` and `path` (names the bundle chose) and `type` and `tags`
 * (the names an agent passes back to the `list_concepts` filters) stripped of line breaks, controls, bidi and TAG
 * characters, whichever bundle it is in.
 *
 * @internal
 */
export const toConceptSummary = (
	concept: LoadedConcept,
	signal: ConceptSignal,
	cited: CitedState,
	bundle?: string,
): ConceptSummary => {
	const summary = engineSummary(concept, signal, cited, bundle);
	return {
		...summary,
		id: UntrustedText.verbatim(summary.id),
		path: UntrustedText.verbatim(summary.path),
		type: UntrustedText.verbatim(summary.type),
		tags: cleanTags(summary.tags),
	};
};
