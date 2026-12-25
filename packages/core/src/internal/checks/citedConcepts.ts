import type { InlineCode, MarkdownNode } from "@effected/markdown";
import type { LoadedConcept } from "../../Bundle.js";
import { ConceptId } from "../../ConceptId.js";
import type { LintCode } from "../../Diagnostic.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import type { LinkTargets } from "../../Graph.js";
import { shown } from "../unsafeText.js";
import type { Located } from "./located.js";

/** The code of {@link citedConceptFindings}. */
export const CITED_CONCEPT_CODE = "cited-concept-missing" satisfies LintCode;

/**
 * A code span that is a concept id and nothing else: two or more segments of letters, digits, `-` and `_`, and `.md` or
 * nothing after them. A dot anywhere else is left out, since such a span is mostly a file name or a member of some code.
 */
const CITED_ID = /^([\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*(?:\/[\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*)+)(?:\.md)?$/u;

/** The nodes whose own destination says what they name: `broken-links` judges it, and their text is only a label. */
const LINKS: ReadonlySet<MarkdownNode["type"]> = new Set(["link", "linkReference", "image", "imageReference"]);

/** The code spans of `node`, in order, without those in the text of a link. */
const codeSpansOf = (node: MarkdownNode): ReadonlyArray<InlineCode> => {
	if (node.type === "inlineCode") return [node];
	return "children" in node && !LINKS.has(node.type) ? node.children.flatMap(codeSpansOf) : [];
};

/** Whether the first segment of `id` is a directory at the top of the bundle that holds a concept, itself or below it. */
const isUnderConcepts = (id: string, { concepts }: LinkTargets): boolean => {
	const top = id.slice(0, id.indexOf("/") + 1);
	return concepts.values().some((concept) => concept.startsWith(top));
};

/** Whether the bundle has the file of `id`, a concept or not, or a directory of that path, which a span may name as well. */
const isPresent = (id: string, { files }: LinkTargets): boolean =>
	files.has(`${id}.md`) || files.values().some((file) => file.startsWith(`${id}/`));

/**
 * `cited-concept-missing`: a finding for each code span of the body that is exactly the bundle-relative id of a concept
 * and has no file. Everything a span may be instead is left alone: a path whose first segment is no directory of concepts,
 * a glob, a placeholder, a relative path, a path with a `#heading`, an `index` or a `log`.
 */
export const citedConceptFindings = (concept: LoadedConcept, targets: LinkTargets): ReadonlyArray<Located> =>
	codeSpansOf(concept.document.root).flatMap(({ value, position: { start, end } }) => {
		const id = CITED_ID.exec(value)?.[1];
		if (id === undefined || ConceptId.isReservedFile(`${id}.md`)) return [];
		if (isPresent(id, targets) || !isUnderConcepts(id, targets)) return [];
		return [
			{
				message: `The code span names the concept ${shown(id)}, and the bundle has no file ${shown(`${id}.md`)}`,
				range: DiagnosticRange.fromDocument(concept.document, start.offset, end.offset - start.offset),
			},
		];
	});
