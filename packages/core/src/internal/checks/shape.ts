import type { MarkdownOutline } from "@effected/markdown";
import type { LoadedConcept } from "../../Bundle.js";
import type { LintCode } from "../../Diagnostic.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import type { ResolvedShapes } from "../../Facts.js";
import type { ResolvedShape } from "../../Shape.js";
import { Shape } from "../../Shape.js";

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
}

/**
 * The findings of the `shape` check for one concept: how its heading outline departs from its type's shape, each with
 * a message and the range of the heading it is about (the title's heading for a missing section or lead, none without a
 * title). The ranges are over the document's source.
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
	}));
