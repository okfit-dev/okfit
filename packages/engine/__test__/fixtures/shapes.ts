import type { OkfitConfig } from "@okfit/core";

// The documents and the declared shapes of the shape check's tests (`checks/shape.test.ts`). The same documents seed
// `SHAPES_TREE` of the parity oracle (`fixtures/engine/codes.ts`), with the shapes written as TOML.

type Types = NonNullable<OkfitConfig["types"]>;

/** A concept of `type`: frontmatter, then `body`. The first heading of a body that opens with `# ` is on line 6 (draft: 7). */
const doc = (type: string, body: string, status?: string): string =>
	`---\ntype: ${type}\ntitle: ${type}\n${status === undefined ? "" : `status: ${status}\n`}---\n\n${body}`;

const TWO_LINKS = "See [one](https://example.com/one) and [two](https://example.com/two).\n";

/**
 * The own bundle's types: a Runbook that wants Trigger, Steps (a numbered list) and an end state with two links, in
 * that order; a Glossary that wants text under its title and no section; a Note with no shape; a Fixture whose shape is
 * switched off.
 */
export const SHAPE_CONFIG_TYPES = (): Types => ({
	Runbook: {
		shape: {
			order: ["trigger", "steps", "observable-end-state"],
			sections: {
				trigger: { heading: "Trigger" },
				steps: { heading: "Steps", contains: ["ordered_list"] },
				"observable-end-state": { heading: "Observable end state", aliases: ["End state"], min_links: 2 },
			},
		},
	},
	Glossary: { shape: { lead: "required", extra_sections: "forbid" } },
	Note: {},
	Fixture: { shape: false },
});

/** The documents of the own bundle, by file. */
export const SHAPE_DOCUMENTS: Readonly<Record<string, string>> = {
	// In shape: nothing is reported.
	"runbook-ok.md": doc(
		"Runbook",
		`# Runbook ok\n\nProse.\n\n## Trigger\n\nSomething happens.\n\n## Steps\n\n1. Do it.\n\n## Observable end state\n\n${TWO_LINKS}`,
	),
	// shape-section-missing: no Steps; reported on the title's heading.
	"runbook-missing.md": doc(
		"Runbook",
		`# Runbook missing\n\n## Trigger\n\nSomething happens.\n\n## End state\n\n${TWO_LINKS}`,
	),
	// shape-section-order: Trigger sits after Steps.
	"runbook-order.md": doc(
		"Runbook",
		`# Runbook order\n\n## Steps\n\n1. Do it.\n\n## Trigger\n\nSomething happens.\n\n## End state\n\n${TWO_LINKS}`,
	),
	// shape-section-content: an empty section, a bulleted list where a numbered one is wanted, one link where two are.
	"runbook-content.md": doc(
		"Runbook",
		"# Runbook content\n\n## Trigger\n\n## Steps\n\n- not numbered\n\n## Observable end state\n\nSee [one](https://example.com/one).\n",
	),
	// shape-section-content, two things unmet in one message.
	"runbook-empty-steps.md": doc(
		"Runbook",
		`# Runbook empty steps\n\n## Trigger\n\nSomething happens.\n\n## Steps\n\n## Observable end state\n\n${TWO_LINKS}`,
	),
	// shape-section-duplicate: reported on the second heading.
	"runbook-duplicate.md": doc(
		"Runbook",
		`# Runbook duplicate\n\n## Trigger\n\nSomething happens.\n\n## Trigger\n\nAgain.\n\n## Steps\n\n1. Do it.\n\n## End state\n\n${TWO_LINKS}`,
	),
	// A draft is checked like any other document.
	"runbook-draft.md": doc(
		"Runbook",
		`# Runbook draft\n\n## Trigger\n\nSomething happens.\n\n## Observable end state\n\n${TWO_LINKS}`,
		"draft",
	),
	// No title: the missing section has no range.
	"runbook-no-title.md": doc("Runbook", "## Trigger\n\nSomething happens.\n\n## Steps\n\n1. Do it.\n"),
	// shape-lead-missing and shape-section-unexpected.
	"glossary-notes.md": doc("Glossary", "# Glossary notes\n\n## Notes\n\nSomething.\n"),
	// No title and no text: the lead is missing, with no range.
	"glossary-no-title.md": doc("Glossary", ""),
	// In shape: text under the title.
	"glossary-ok.md": doc("Glossary", "# Glossary ok\n\nA term.\n"),
	// A type with no shape, and a type whose shape is off.
	"note.md": doc("Note", "# Note\n\n## Anything\n\nSomething.\n"),
	"fixture.md": doc("Fixture", "# Fixture\n\nNothing.\n"),
};

/** The other bundle's types: its Runbook wants a Rollback and nothing else; its Glossary has no shape. */
export const SHAPE_OTHER_TYPES = (): Types => ({
	Runbook: { shape: { sections: { rollback: { heading: "Rollback" } } } },
	Glossary: {},
});

/** The other bundle's documents: the consumer's shapes would report both. */
export const SHAPE_OTHER_DOCUMENTS: Readonly<Record<string, string>> = {
	"runbook.md": doc("Runbook", "# Other runbook\n\n## Trigger\n\nSomething happens.\n\n## Steps\n\n1. Do it.\n"),
	"glossary.md": doc("Glossary", "# Glossary\n\n## Notes\n\nSomething.\n"),
};
