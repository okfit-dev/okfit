import type { ShapeContentKind, ShapeFinding, ShapeUnmet } from "../Shape.js";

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
export const messageOf = (type: string, finding: ShapeFinding): string => {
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
