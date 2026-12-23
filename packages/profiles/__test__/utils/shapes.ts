// Helpers for the shape tests: a type's declared shape resolved, a body built from a line of `REAL_HEADINGS`, and what the
// shape says of a body.
import { MarkdownOutline } from "@effected/markdown";
import type { ResolvedShape } from "@okfit/core";
import { Bundle, Shape } from "@okfit/core";
import { Option } from "effect";
import { softwareProject } from "./softwareProject.js";

/** The names of the types that declare a shape, in the manifest's order. */
export const shapedTypes: ReadonlyArray<string> = Object.entries(softwareProject.config.types ?? {})
	.filter(([, type]) => type.shape !== undefined)
	.map(([name]) => name);

/** The shape `software-project` declares for `type`, resolved. Throws for a type that declares none. */
export const shapeOf = (type: string): ResolvedShape =>
	Option.getOrThrow(Shape.resolve(type, softwareProject.config.types?.[type]?.shape));

/** The body a line of `REAL_HEADINGS` stands for: a title, then each section with a line of text or a numbered list. */
export const bodyOf = (line: string): string => {
	const [first, ...rest] = line.split(" | ");
	const lead = first === "+lead";
	const sections = (lead ? rest : [first ?? "", ...rest]).map((section) =>
		section.endsWith(" +ol") ? `## ${section.slice(0, -" +ol".length)}\n\n1. Text.` : `## ${section}\n\nText.`,
	);
	return `${["# Title", ...(lead ? ["Text."] : []), ...sections].join("\n\n")}\n`;
};

/** What the shape of `type` reports for `body`, as `<code> <section or heading>`, with no severity applied: every code is on. */
export const departures = (type: string, body: string): ReadonlyArray<string> => {
	const { concept } = Bundle.parseFile("a.md", `---\ntype: ${type}\n---\n\n${body}`);
	if (concept === undefined) throw new Error("the body did not parse as a concept");
	return Shape.compare(shapeOf(type), MarkdownOutline.of(concept.document)).map((finding) =>
		"heading" in finding ? `${finding.code} ${finding.heading}` : finding.code,
	);
};
