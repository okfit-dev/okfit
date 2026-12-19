import type { MarkdownOutline } from "@effected/markdown";
import type { LoadedConcept } from "../../Bundle.js";
import type { LintCode } from "../../Diagnostic.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import type { ResolvedShapes } from "../../Facts.js";
import type { ResolvedShape, ShapeContentKind, ShapeFinding, ShapeUnmet } from "../../Shape.js";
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
export const shapeOfType = (shapes: ResolvedShapes, type: string): ResolvedShape | undefined =>
	Object.hasOwn(shapes, type) ? shapes[type] : undefined;

/** One finding of the `shape` check before it becomes a `Diagnostic`: its code, message and range. */
export interface ShapeLocated {
	readonly code: (typeof SHAPE_CODES)[number];
	readonly message: string;
	readonly range: DiagnosticRange | undefined;
}

const KIND_TEXT: Readonly<Record<ShapeContentKind, string>> = {
	ordered_list: "a numbered list",
	unordered_list: "a bulleted list",
	list: "a list",
	table: "a table",
	code_fence: "a code block",
};

/** `a`, `a and b`, `a, b and c`. */
const joined = (items: ReadonlyArray<string>): string =>
	items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** What a section lacks, in one clause: `is empty`, `must contain ...`, or both. */
const lacking = (unmet: ReadonlyArray<ShapeUnmet>): string => {
	const wants = unmet.flatMap((entry) => {
		if (entry._tag === "contains") return [KIND_TEXT[entry.kind]];
		if (entry._tag === "links")
			return [`at least ${entry.required} ${entry.required === 1 ? "link" : "links"} (it has ${entry.actual})`];
		return [];
	});
	return [
		...(unmet.some((entry) => entry._tag === "empty") ? ["is empty"] : []),
		...(wants.length === 0 ? [] : [`must contain ${joined(wants)}`]),
	].join(" and ");
};

/**
 * The message of a finding. A present section is named as the document writes it, a missing one as the shape declares
 * it; `type` is the concept's type.
 */
const messageOf = (type: string, finding: ShapeFinding): string => {
	switch (finding._tag) {
		case "missing":
			return `Type "${type}" requires a section "${finding.heading}"${
				finding.foundAtDepth === undefined ? "" : ` (found at depth ${finding.foundAtDepth})`
			}`;
		case "order":
			return `Section "${finding.heading}" should come ${finding.relation} "${finding.targetHeading}"`;
		case "content":
			return `Section "${finding.heading}" ${lacking(finding.unmet)}`;
		case "unexpected":
			return `Type "${type}" does not declare a section "${finding.heading}"`;
		case "duplicate":
			return `Section "${finding.heading}" appears more than once`;
		case "lead-missing":
			return `Type "${type}" requires text under the title`;
	}
};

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
		message: messageOf(concept.frontmatter.type, finding),
		range:
			finding.range === undefined
				? undefined
				: DiagnosticRange.fromOffset(concept.document.source, finding.range.offset, finding.range.length),
	}));
