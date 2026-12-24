import type { MarkdownOutline } from "@effected/markdown";
import { Result } from "effect";
import type { LoadedConcept } from "../../Bundle.js";
import type { LintCode } from "../../Diagnostic.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import { DiagnosticFix } from "../../DiagnosticFix.js";
import type { ResolvedShapes } from "../../Facts.js";
import type { DocumentProse } from "../../Prose.js";
import { Prose } from "../../Prose.js";
import type { ResolvedShape } from "../../Shape.js";
import { Shape } from "../../Shape.js";
import type { Located } from "./located.js";

/** The codes of the `shape` check, in report order: the check's own `codes`. */
export const SHAPE_CODES = [
	"shape-section-missing",
	"shape-section-order",
	"shape-section-content",
	"shape-section-unexpected",
	"shape-section-duplicate",
	"shape-lead-missing",
] as const satisfies ReadonlyArray<LintCode>;

/** The shape of `type` in the bundle's shapes, `undefined` for a type that declares none. */
export const shapeOfType = (shapes: ResolvedShapes, type: string): ResolvedShape | undefined => shapes.get(type);

/** One finding of the `shape` check before it becomes a `Diagnostic`: its code, message and range. */
export interface ShapeLocated {
	readonly code: (typeof SHAPE_CODES)[number];
	readonly message: string;
	readonly range: DiagnosticRange | undefined;
	readonly fix?: DiagnosticFix;
}

/** The insert of a missing section, a suggestion since it writes an empty one; none when the document has no place for it. */
const insertOf = (
	shape: ResolvedShape,
	outline: MarkdownOutline,
	{ section, heading }: { readonly section: string; readonly heading: string },
): { readonly fix?: DiagnosticFix } =>
	Result.match(Shape.fix(shape, outline, section), {
		onFailure: () => ({}),
		onSuccess: (edit) => ({
			fix: DiagnosticFix.make({ title: `Insert section "${heading}"`, edits: [edit], safe: false }),
		}),
	});

/**
 * The findings of the `shape` check for one concept: how its heading outline departs from its type's shape, each with
 * a message and the range of the heading it is about (the title's heading for a missing section or lead, none without a
 * title). The ranges are over the document's source. A missing section carries the edit that inserts it.
 */
export const shapeFindings = (
	concept: LoadedConcept,
	shape: ResolvedShape,
	outline: MarkdownOutline,
): ReadonlyArray<ShapeLocated> =>
	Shape.compare(shape, outline).map((finding) => ({
		code: finding.code,
		message: Shape.message(shape, finding),
		range:
			finding.range === undefined
				? undefined
				: DiagnosticRange.fromDocument(concept.document, finding.range.offset, finding.range.length),
		...(finding._tag === "missing" ? insertOf(shape, outline, finding) : {}),
	}));

/**
 * The findings of `shape-section-words` for one concept: each section with a declared `min_words` that holds fewer, at its
 * heading. A section with nothing in it is left to `shape-section-content`, or allowed. The prose is looked at only when a
 * section the document has declares a minimum.
 */
export const shapeWordsFindings = (
	concept: LoadedConcept,
	shape: ResolvedShape,
	outline: MarkdownOutline,
	prose: DocumentProse,
): ReadonlyArray<Located> =>
	Shape.present(shape, outline).flatMap(({ declared: { minWords }, section, empty }) => {
		if (minWords === undefined || empty) return [];
		const words = Prose.wordsIn(prose, section.bodyRange);
		if (words >= minWords) return [];
		return [
			{
				message: `Section "${section.text}" holds ${words} ${words === 1 ? "word" : "words"}; its shape asks for at least ${minWords}`,
				range: DiagnosticRange.fromDocument(concept.document, section.headingRange.offset, section.headingRange.length),
			},
		];
	});
