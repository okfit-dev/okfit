// Shared helpers for the shape tests: declarations, an outline of a text and the edit of a fix applied to it.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { MarkdownRange } from "@effected/markdown";
import { MarkdownEdit, MarkdownOutline } from "@effected/markdown";
import { Option, Result } from "effect";
import { Bundle } from "../../src/Bundle.js";
import type { ResolvedShape, ShapeDeclaration, ShapeFinding, ShapeTable } from "../../src/Shape.js";
import { Shape } from "../../src/Shape.js";

/** The Decision shape of the design (S18), as a profile declares it. */
export const DECISION: ShapeTable = {
	order: ["context", "decision", "alternatives-rejected", "consequences"],
	sections: {
		context: { heading: "Context" },
		decision: { heading: "Decision" },
		"alternatives-rejected": { heading: "Alternatives rejected", aliases: ["Rejected", "Alternatives considered"] },
		consequences: { heading: "Consequences" },
	},
};

/** The Runbook shape of the design: Steps holds a numbered list. */
export const RUNBOOK: ShapeTable = {
	order: ["trigger", "steps", "observable-end-state"],
	sections: {
		trigger: { heading: "Trigger" },
		steps: { heading: "Steps", contains: ["ordered_list"], role: "procedure" },
		"observable-end-state": { heading: "Observable end state", aliases: ["End state"] },
	},
};

/** `declaration` resolved, which must give a shape. */
export const resolved = (type: string, declaration: ShapeDeclaration): ResolvedShape =>
	Option.getOrThrow(Shape.resolve(type, declaration));

/** The outline of `text`, parsed as `Bundle.load` parses a bundle file. */
export const outlineOf = (text: string): MarkdownOutline =>
	MarkdownOutline.of(Result.getOrThrow(Bundle.parseDocument(text)));

/** The text a range covers. */
export const textAt = (text: string, range: MarkdownRange | undefined): string | undefined =>
	range === undefined ? undefined : text.slice(range.offset, range.offset + range.length);

/** `text` with the edit applied. */
export const applyEdit = (text: string, edit: MarkdownEdit): string => MarkdownEdit.applyAll(text, [edit]);

/** Every section of an outline as `depth text`, in document order, subsections included. */
export const headingsOf = (outline: MarkdownOutline): ReadonlyArray<string> => {
	const lines: Array<string> = [];
	const walk = (sections: MarkdownOutline["sections"]): void => {
		for (const section of sections) {
			lines.push(`${section.depth} ${section.text}`);
			walk(section.children);
		}
	};
	walk(outline.sections);
	return lines;
};

/** A finding reduced to what a table of expectations states: its tag, the section it is about and the text of its range. */
export const brief = (text: string, finding: ShapeFinding): string => {
	const about = "section" in finding ? finding.section : "heading" in finding ? finding.heading : "-";
	return `${finding._tag} ${about} @ ${textAt(text, finding.range) ?? "none"}`;
};

/**
 * Real Decision bodies, copied from this repository's `okf/decisions` into `fixtures/decisions/` (static, so a later edit
 * of a live concept moves no test): the common four sections, two that add a section, one with an extra section between
 * the shaped ones and one with H3 subsections, one that names Rejected for Alternatives rejected and has no Consequences
 * and one that has Cost for Consequences. As `[file, text]`.
 */
export const FIXTURE_DECISIONS: ReadonlyArray<readonly [string, string]> = (() => {
	const dir = resolve(import.meta.dirname, "../fixtures/decisions");
	return readdirSync(dir)
		.filter((name) => name.endsWith(".md"))
		.sort()
		.map((name) => [name, readFileSync(join(dir, name), "utf8")] as const);
})();
