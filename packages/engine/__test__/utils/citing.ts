import { MarkdownDocument, MarkdownParseOptions } from "@effected/markdown";
import { Concept, ConceptId, LoadedConcept } from "@okfit/core";
import { Option, Result } from "effect";

/** A concept, `thing.md`, whose `sources` cite `resources`. */
export const conceptCiting = (resources: ReadonlyArray<string>): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize("thing.md")),
		path: "thing.md",
		frontmatter: Concept.make({
			type: "Module",
			extensions: {},
			raw: {},
			sources: resources.map((resource) => ({ resource })),
		}),
		document: Result.getOrThrow(MarkdownDocument.parseResult("", MarkdownParseOptions.make({ frontmatter: true }))),
		computationBody: Option.none(),
	});
