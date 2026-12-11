import type { LoadedConcept } from "../../Bundle.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import type { Located } from "./located.js";

/**
 * The bodies of the footnote lints, shared by the lint rules (over every concept) and the per-document checks (over
 * one), so the two cannot drift.
 */

/**
 * Every footnote label a concept uses, once each in source order, with the offset of its first
 * `[^label]` marker: resolved references, definitions and the markers the parser rejected for want
 * of a definition. A marker in a code span or block, or an escaped one, is literal text and absent.
 */
const footnoteLabelsOf = (
	concept: LoadedConcept,
): ReadonlyArray<{ readonly label: string; readonly offset: number }> => {
	const markers = [
		...concept.document
			.findAll((node) => node.type === "footnoteReference" || node.type === "footnoteDefinition")
			.flatMap((node) =>
				node.type === "footnoteReference" || node.type === "footnoteDefinition"
					? [{ label: node.label ?? node.identifier, offset: node.position.start.offset }]
					: [],
			),
		...concept.document.unresolvedFootnoteReferences.map((marker) => ({
			label: marker.label,
			offset: marker.position.start.offset,
		})),
	].sort((left, right) => left.offset - right.offset);
	const seen = new Set<string>();
	const first: Array<{ readonly label: string; readonly offset: number }> = [];
	for (const marker of markers) {
		if (seen.has(marker.label)) {
			continue;
		}
		seen.add(marker.label);
		first.push(marker);
	}
	return first;
};

export const footnoteSourceUnknownFindings = (concept: LoadedConcept): ReadonlyArray<Located> => {
	const ids = new Set((concept.frontmatter.sources ?? []).flatMap((s) => (s.id === undefined ? [] : [s.id])));
	if (ids.size === 0) {
		return [];
	}
	const out: Array<Located> = [];
	for (const { label, offset } of footnoteLabelsOf(concept)) {
		if (ids.has(label)) {
			continue;
		}
		out.push({
			message: `Footnote label "${label}" must equal a sources[].id exactly (declared: ${[...ids].join(", ")})`,
			range: DiagnosticRange.fromOffset(concept.document.source, offset, label.length + 3),
		});
	}
	return out;
};

// Markdownlint's MD052, so a bundle passes an ordinary repo's lint (issue #32):
// `footnote-source-unknown` checks a label against sources[].id and stops there,
// so a declared source referenced without a `[^id]: ...` line rendered as
// literal text and validated clean.
export const footnoteUndefinedFindings = (concept: LoadedConcept): ReadonlyArray<Located> => {
	const source = concept.document.source;
	const seen = new Set<string>();
	const out: Array<Located> = [];
	// The parser records each marker it rejects for want of a definition, so a marker in a code
	// span or code block never appears, and label matching follows GFM (case-insensitive).
	for (const marker of concept.document.unresolvedFootnoteReferences) {
		if (seen.has(marker.label)) {
			continue;
		}
		seen.add(marker.label);
		const { start, end } = marker.position;
		out.push({
			message: `Footnote "${marker.label}" is referenced but has no [^${marker.label}]: definition`,
			range: DiagnosticRange.fromOffset(source, start.offset, end.offset - start.offset),
		});
	}
	return out;
};
