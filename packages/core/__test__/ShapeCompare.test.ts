import { assert, describe, it } from "@effect/vitest";
import type { MarkdownOutline, OutlinePlace } from "@effected/markdown";
import { Option, Result } from "effect";
import type { ShapeDeclaration, ShapeFinding } from "../src/Shape.js";
import { Shape } from "../src/Shape.js";
import {
	DECISION,
	FIXTURE_DECISIONS,
	RUNBOOK,
	applyEdit,
	brief,
	headingsOf,
	outlineOf,
	resolved,
	textAt,
} from "./utils/shapeFixtures.js";

const decision = resolved("Decision", DECISION);
const runbook = resolved("Runbook", RUNBOOK);

/** A concept body: a title, then each `[heading, body]` as a depth-2 section. */
const body = (sections: ReadonlyArray<readonly [string, string]>, lead = "Lead text."): string =>
	`# Title\n\n${lead === "" ? "" : `${lead}\n\n`}${sections.map(([heading, text]) => `## ${heading}\n\n${text === "" ? "" : `${text}\n\n`}`).join("")}`;

const FULL = [
	["Context", "Why."],
	["Decision", "What."],
	["Alternatives rejected", "Others."],
	["Consequences", "After."],
] as const;

const compareText = (shape: typeof decision, text: string) => Shape.compare(shape, outlineOf(text));
const briefs = (shape: typeof decision, text: string) =>
	compareText(shape, text).map((finding) => brief(text, finding));

describe("Shape.resolve", () => {
	it("gives no shape for no declaration or for false", () => {
		assert.isTrue(Option.isNone(Shape.resolve("Note", undefined)));
		assert.isTrue(Option.isNone(Shape.resolve("Note", false)));
		// Control: an empty table is a shape with nothing declared.
		const empty = Option.getOrThrow(Shape.resolve("Note", {}));
		assert.deepStrictEqual(empty, {
			type: "Note",
			lead: "optional",
			extraSections: "allow",
			order: [],
			sections: [],
			notes: [],
		});
	});

	it("fills the defaults and computes the slugs of a heading and its aliases", () => {
		const alternatives = decision.sections.find((section) => section.id === "alternatives-rejected");
		assert.deepStrictEqual(alternatives, {
			id: "alternatives-rejected",
			heading: "Alternatives rejected",
			slugs: ["alternatives-rejected", "rejected", "alternatives-considered"],
			required: true,
			allowEmpty: false,
			contains: [],
			minLinks: 0,
		});
		assert.deepStrictEqual(decision.order, ["context", "decision", "alternatives-rejected", "consequences"]);
		assert.deepStrictEqual(decision.notes, []);
		const steps = runbook.sections.find((section) => section.id === "steps");
		assert.deepStrictEqual(steps?.contains, ["ordered_list"]);
		assert.strictEqual(steps?.role, "procedure");
		assert.isFalse("minWords" in (steps ?? {}));
		const words = resolved("Spec", { sections: { description: { heading: "Description", min_words: 50 } } });
		assert.strictEqual(words.sections[0]?.minWords, 50);
	});

	it("puts the ordered sections first, in order, then the others by id", () => {
		const shape = resolved("Spec", {
			order: ["b", "a"],
			sections: { z: { heading: "Z" }, a: { heading: "A" }, b: { heading: "B" }, m: { heading: "M" } },
		});
		assert.deepStrictEqual(
			shape.sections.map((section) => section.id),
			["b", "a", "m", "z"],
		);
	});

	it("sets aside an order entry that names no section, and a repeated one, and notes them", () => {
		const shape = resolved("Spec", {
			order: ["a", "ghost", "b", "a"],
			sections: { a: { heading: "A" }, b: { heading: "B" } },
		});
		assert.deepStrictEqual(shape.order, ["a", "b"]);
		assert.deepStrictEqual(shape.notes, [
			{ _tag: "order-entry-repeated", id: "a" },
			{ _tag: "order-entry-unknown", id: "ghost" },
		]);
	});

	it("sets aside a section with no heading, or none that has a slug", () => {
		const shape = resolved("Spec", {
			order: ["a", "b"],
			sections: { a: { required: false }, b: { heading: "!!!" }, c: { heading: "C" } },
		});
		assert.deepStrictEqual(
			shape.sections.map((section) => section.id),
			["c"],
		);
		// An ordered id that was set aside is noted once, for why it was set aside, not again as an unknown order entry.
		assert.deepStrictEqual(shape.notes, [
			{ _tag: "section-heading-missing", id: "a" },
			{ _tag: "section-heading-missing", id: "b" },
		]);
		assert.deepStrictEqual(shape.order, []);
	});

	it("sets aside a second section whose slug is taken, and drops a colliding or empty alias", () => {
		const shape = resolved("Spec", {
			order: ["first", "second"],
			sections: {
				first: { heading: "Why", aliases: ["Reason", "why?", "???"] },
				second: { heading: "WHY!", aliases: ["Other"] },
				third: { heading: "Third", aliases: ["Reason"] },
			},
		});
		assert.deepStrictEqual(
			shape.sections.map((section) => [section.id, section.slugs]),
			[
				["first", ["why", "reason"]],
				["third", ["third"]],
			],
		);
		// Every heading is claimed before any alias: the heading collision is noted first.
		assert.deepStrictEqual(shape.notes, [
			{ _tag: "slug-collision", id: "second", slug: "why", holder: "first" },
			{ _tag: "alias-empty", id: "first", alias: "???" },
			{ _tag: "slug-collision", id: "third", slug: "reason", holder: "first" },
		]);
	});

	describe("a heading beats another section's alias", () => {
		// `a` is claimed before `b` (ids sort), so an alias of `a` used to win `b`'s own heading and set `b` aside whole.
		const aliasFirst = resolved("Spec", {
			sections: { a: { heading: "Alpha", aliases: ["Beta"] }, b: { heading: "Beta" } },
		});
		// The other direction: the alias holder is claimed after the heading it collides with.
		const aliasLast = resolved("Spec", {
			sections: { a: { heading: "Alpha" }, b: { heading: "Beta", aliases: ["Alpha"] } },
		});

		it("keeps both sections and drops the alias, whichever claims first", () => {
			assert.deepStrictEqual(
				aliasFirst.sections.map((section) => [section.id, section.slugs]),
				[
					["a", ["alpha"]],
					["b", ["beta"]],
				],
			);
			assert.deepStrictEqual(aliasFirst.notes, [{ _tag: "slug-collision", id: "a", slug: "beta", holder: "b" }]);
			assert.deepStrictEqual(
				aliasLast.sections.map((section) => [section.id, section.slugs]),
				[
					["a", ["alpha"]],
					["b", ["beta"]],
				],
			);
			assert.deepStrictEqual(aliasLast.notes, [{ _tag: "slug-collision", id: "b", slug: "alpha", holder: "a" }]);
		});

		it("never drops a required section: a document's `## Beta` is the section whose heading it is", () => {
			const text = body([
				["Alpha", "One."],
				["Beta", "Two."],
			]);
			assert.deepStrictEqual(compareText(aliasFirst, text), []);
			// Control: without the Beta section in the text, `b` is reported, which it could not be while set aside.
			assert.deepStrictEqual(briefs(aliasFirst, body([["Alpha", "One."]])), ["missing b @ # Title"]);
			assert.deepStrictEqual(briefs(aliasLast, body([["Beta", "Two."]])), ["missing a @ # Title"]);
		});
	});

	it("never throws, whatever the declaration holds", () => {
		for (const declaration of [
			{},
			{ order: ["x"] },
			{ sections: { x: {} } },
			{ sections: { x: { heading: "" } } },
			{ order: ["a", "a", "a"], sections: { a: { heading: "A", aliases: ["A", "a", "!"] } } },
		] satisfies ReadonlyArray<ShapeDeclaration>) {
			assert.isTrue(Option.isSome(Shape.resolve("T", declaration)), JSON.stringify(declaration));
		}
	});
});

describe("Shape.compare", () => {
	it("reports a Runbook without Steps as one Missing, whose insertion goes after Trigger", () => {
		const text = "# Deploy\n\nIntro.\n\n## Trigger\n\nA tag.\n\n## Observable end state\n\nLive.\n";
		const outline = outlineOf(text);
		assert.deepStrictEqual(
			Shape.compare(runbook, outline).map((finding) => brief(text, finding)),
			["missing steps @ # Deploy"],
		);
		const found = Shape.insertion(runbook, outline, "steps");
		assert.deepStrictEqual(Option.getOrThrow(found), { heading: "Steps", depth: 2, at: { after: "trigger" } });
	});

	it("reports nothing for a document in shape", () => {
		assert.deepStrictEqual(compareText(decision, body(FULL)), []);
	});

	describe("a table of documents against the Decision shape", () => {
		const cases: ReadonlyArray<{
			readonly name: string;
			readonly text: string;
			readonly expected: ReadonlyArray<string>;
			readonly shape?: typeof decision;
		}> = [
			{
				name: "the last section is missing",
				text: body(FULL.slice(0, 3)),
				expected: ["missing consequences @ # Title"],
			},
			{
				name: "the first and a middle section are missing, each reported on the title",
				text: body([FULL[1], FULL[3]]),
				expected: ["missing context @ # Title", "missing alternatives-rejected @ # Title"],
			},
			{
				name: "a section is out of order",
				text: body([FULL[1], FULL[0], FULL[2], FULL[3]]),
				expected: ["order context @ ## Context"],
			},
			{
				name: "a section is empty",
				text: body([FULL[0], ["Decision", ""], FULL[2], FULL[3]]),
				expected: ["content decision @ ## Decision"],
			},
			{
				name: "a section appears twice, and the second heading is the one reported",
				text: body([FULL[0], FULL[1], ["Context", "Again."], FULL[2], FULL[3]]),
				expected: ["duplicate context @ ## Context"],
			},
			{
				name: "an extra section is allowed by default",
				text: body([FULL[0], FULL[1], ["Notes", "Extra."], FULL[2], FULL[3]]),
				expected: [],
			},
			{
				name: "an extra section is reported when the shape forbids extras",
				text: body([FULL[0], FULL[1], ["Notes", "Extra."], FULL[2], FULL[3]]),
				expected: ["unexpected Notes @ ## Notes"],
				shape: resolved("Decision", { ...DECISION, extra_sections: "forbid" }),
			},
			{
				name: "text under the title is required and absent",
				text: body(FULL, ""),
				expected: ["lead-missing - @ # Title"],
				shape: resolved("Decision", { ...DECISION, lead: "required" }),
			},
			{
				name: "no title: a missing section has no range",
				text: "## Context\n\nWhy.\n\n## Decision\n\nWhat.\n\n## Alternatives rejected\n\nOthers.\n",
				expected: ["missing consequences @ none"],
			},
			{
				name: "no title and a required lead: nothing precedes the first section",
				text: "## Context\n\nWhy.\n\n## Decision\n\nWhat.\n\n## Alternatives rejected\n\nOthers.\n\n## Consequences\n\nAfter.\n",
				expected: ["lead-missing - @ none"],
				shape: resolved("Decision", { ...DECISION, lead: "required" }),
			},
			{
				name: "no title but text before the first section is the lead",
				text: "Preface.\n\n## Context\n\nWhy.\n\n## Decision\n\nWhat.\n\n## Alternatives rejected\n\nOthers.\n\n## Consequences\n\nAfter.\n",
				expected: [],
				shape: resolved("Decision", { ...DECISION, lead: "required" }),
			},
			{
				name: "a depth-3 heading is a subsection, not a section: it is neither claimed nor unexpected",
				text: `${body(FULL)}### Context\n\nA subsection.\n`,
				expected: [],
				shape: resolved("Decision", { ...DECISION, extra_sections: "forbid" }),
			},
			{
				name: "a required section that is only a depth-3 heading is still missing",
				text: "# Title\n\nLead.\n\n### Consequences\n\nDeep.\n",
				expected: [
					"missing context @ # Title",
					"missing decision @ # Title",
					"missing alternatives-rejected @ # Title",
					"missing consequences @ # Title",
				],
			},
			{
				name: "an optional section absent reports nothing",
				text: body(FULL.slice(0, 3)),
				expected: [],
				shape: resolved("Decision", {
					...DECISION,
					sections: { ...DECISION.sections, consequences: { heading: "Consequences", required: false } },
				}),
			},
			{
				name: "an empty section allowed to be empty reports nothing",
				text: body([FULL[0], ["Decision", ""], FULL[2], FULL[3]]),
				expected: [],
				shape: resolved("Decision", {
					...DECISION,
					sections: { ...DECISION.sections, decision: { heading: "Decision", allow_empty: true } },
				}),
			},
		];
		for (const entry of cases) {
			it(entry.name, () => {
				assert.deepStrictEqual(briefs(entry.shape ?? decision, entry.text), entry.expected);
			});
		}
	});

	it("reports a Duplicate on the second heading, not the first", () => {
		const text = body([FULL[0], FULL[1], ["Context", "Again."], FULL[2], FULL[3]]);
		const [finding] = compareText(decision, text);
		assert.strictEqual(finding?._tag, "duplicate");
		assert.strictEqual(finding?.range?.offset, text.lastIndexOf("## Context"));
		// The first heading is the section the other rules read: an empty first one is reported, the second one's text is not read.
		const emptyFirst = body([["Context", ""], FULL[1], ["Context", "Again."], FULL[2], FULL[3]]);
		assert.deepStrictEqual(
			briefs(decision, emptyFirst),
			["duplicate context @ ## Context", "content context @ ## Context"].reverse(),
		);
	});

	it("matches a heading by the slug of the heading or an alias: case and punctuation do not matter", () => {
		for (const heading of ["Rejected", "ALTERNATIVES CONSIDERED", "alternatives rejected!", "Alternatives-Rejected"]) {
			const text = body([FULL[0], FULL[1], [heading, "Others."], FULL[3]]);
			assert.deepStrictEqual(compareText(decision, text), [], heading);
		}
		// Control: a heading that is neither is not that section.
		const other = body([FULL[0], FULL[1], ["Options considered", "Others."], FULL[3]]);
		assert.deepStrictEqual(briefs(decision, other), ["missing alternatives-rejected @ # Title"]);
	});

	it("does not mistake a heading that has no slug for a section", () => {
		const text = `${body(FULL)}## !!!\n\nNothing.\n`;
		assert.deepStrictEqual(compareText(decision, text), []);
		assert.deepStrictEqual(briefs(resolved("Decision", { ...DECISION, extra_sections: "forbid" }), text), [
			"unexpected !!! @ ## !!!",
		]);
	});

	it("lets extra sections sit between ordered ones without an Order finding", () => {
		const text = body([FULL[0], ["Notes", "x"], FULL[1], ["Appendix", "y"], FULL[2], FULL[3]]);
		assert.deepStrictEqual(compareText(decision, text), []);
	});

	it("keeps the longest run in order and flags each other section, naming the kept section", () => {
		const order = ["a", "b", "c", "d", "e"];
		const sections = Object.fromEntries(order.map((id) => [id, { heading: id.toUpperCase() }]));
		const shape = resolved("Spec", { order, sections });
		const text = (headings: ReadonlyArray<string>) => body(headings.map((heading) => [heading, "x"] as const));
		const orderFindings = (headings: ReadonlyArray<string>) =>
			compareText(shape, text(headings)).flatMap((finding) =>
				finding._tag === "order" ? [`${finding.section} ${finding.relation} ${finding.target}`] : [],
			);
		// One out-of-place section after four in order: it belongs last.
		assert.deepStrictEqual(orderFindings(["E", "A", "B", "C", "D"]), ["e after d"]);
		// One at the end that belongs first.
		assert.deepStrictEqual(orderFindings(["B", "C", "D", "E", "A"]), ["a before b"]);
		// A tie of the longest runs keeps the earliest: [b, a] keeps b, [b, a, c] keeps b and c.
		assert.deepStrictEqual(orderFindings(["B", "A"]), ["a before b"]);
		assert.deepStrictEqual(orderFindings(["B", "A", "C"]), ["a before b"]);
		// A reversed pair of runs keeps the longer one.
		assert.deepStrictEqual(orderFindings(["D", "E", "A", "B", "C"]).sort(), ["d after c", "e after c"]);
		// Several flagged at once, each against the kept ones.
		assert.deepStrictEqual(orderFindings(["C", "B", "A"]), ["b before c", "a before c"]);
		// Control: in order, nothing; and a missing section is not an out-of-order one.
		assert.deepStrictEqual(orderFindings(["A", "B", "C", "D", "E"]), []);
		assert.deepStrictEqual(orderFindings(["A", "C", "E"]), []);
	});

	it("reports an Order finding on the section's own heading, naming the heading text the document uses", () => {
		const text = body([["Decision", "What."], ["context", "Why."], FULL[2], FULL[3]]);
		const [finding] = compareText(decision, text);
		assert.strictEqual(finding?._tag, "order");
		if (finding?._tag !== "order") return;
		assert.deepStrictEqual(
			[
				finding.section,
				finding.heading,
				finding.relation,
				finding.target,
				finding.targetHeading,
				textAt(text, finding.range),
			],
			["context", "context", "before", "decision", "Decision", "## context"],
		);
	});

	describe("content rules", () => {
		const steps = (text: string) =>
			briefs(runbook, `# Run\n\n## Trigger\n\nA tag.\n\n${text}\n## Observable end state\n\nLive.\n`);

		it("requires a kind of block, and a numbered list is not a bulleted one", () => {
			assert.deepStrictEqual(steps("## Steps\n\n1. Build.\n2. Ship.\n"), []);
			assert.deepStrictEqual(steps("## Steps\n\n- Build.\n- Ship.\n"), ["content steps @ ## Steps"]);
			assert.deepStrictEqual(steps("## Steps\n\nBuild, then ship.\n"), ["content steps @ ## Steps"]);
		});

		it("is met by a subsection: a Steps section split into H3 steps holds the lists of its steps", () => {
			assert.deepStrictEqual(steps("## Steps\n\n### Build\n\n1. Compile.\n\n### Ship\n\nPush.\n"), []);
			// Control: the same split with no numbered list in any step is unmet.
			assert.deepStrictEqual(steps("## Steps\n\n### Build\n\nCompile.\n\n### Ship\n\nPush.\n"), [
				"content steps @ ## Steps",
			]);
			// A section holding only subsections is not empty.
			const shape = resolved("Doc", { sections: { guide: { heading: "Guide" } } });
			assert.deepStrictEqual(briefs(shape, "# T\n\n## Guide\n\n### Part\n\nText.\n"), []);
			assert.deepStrictEqual(briefs(shape, "# T\n\n## Guide\n\n### Part\n"), ["content guide @ ## Guide"]);
		});

		it("lists everything unmet in one finding per section", () => {
			const outline = outlineOf("# Run\n\n## Trigger\n\nA tag.\n\n## Steps\n\n## Observable end state\n\nLive.\n");
			const findings = Shape.compare(runbook, outline);
			assert.lengthOf(findings, 1);
			const [finding] = findings;
			assert.deepStrictEqual(finding?._tag === "content" ? finding.unmet : undefined, [
				{ _tag: "empty" },
				{ _tag: "contains", kind: "ordered_list" },
			]);
		});

		const kinds: ReadonlyArray<readonly [string, string, string]> = [
			["unordered_list", "- a\n- b\n", "1. a\n"],
			["list", "1. a\n", "Text.\n"],
			["table", "| a | b |\n| - | - |\n| 1 | 2 |\n", "- a\n"],
			["code_fence", "```sh\nls\n```\n", "    indented\n"],
		];
		for (const [kind, holds, lacks] of kinds) {
			it(`requires ${kind}`, () => {
				const shape = resolved("Doc", { sections: { part: { heading: "Part", contains: [kind as "list"] } } });
				assert.deepStrictEqual(briefs(shape, `# T\n\n## Part\n\n${holds}`), [], `${kind} met`);
				assert.deepStrictEqual(
					briefs(shape, `# T\n\n## Part\n\n${lacks}`),
					["content part @ ## Part"],
					`${kind} unmet`,
				);
			});
		}

		it("counts links over the section and its subsections", () => {
			const shape = resolved("Doc", { sections: { refs: { heading: "Refs", min_links: 2 } } });
			assert.deepStrictEqual(briefs(shape, "# T\n\n## Refs\n\n[a](a.md) and [b](b.md).\n"), []);
			assert.deepStrictEqual(briefs(shape, "# T\n\n## Refs\n\n[a](a.md).\n\n### More\n\n[b](b.md).\n"), []);
			const outline = outlineOf("# T\n\n## Refs\n\n[a](a.md).\n");
			const [finding] = Shape.compare(shape, outline);
			assert.deepStrictEqual(finding?._tag === "content" ? finding.unmet : undefined, [
				{ _tag: "links", required: 2, actual: 1 },
			]);
		});

		it("does not read the content of a missing section, a duplicate, or min_words", () => {
			const shape = resolved("Doc", { sections: { part: { heading: "Part", min_words: 500 } } });
			assert.deepStrictEqual(briefs(shape, "# T\n\n## Part\n\nShort.\n"), []);
		});
	});

	describe("documents that are not a plain title and sections", () => {
		const RULE = "Why.\n\n";
		const cases: ReadonlyArray<{
			readonly name: string;
			readonly text: string;
			readonly expected: ReadonlyArray<string>;
		}> = [
			{
				name: "every heading at depth 1: the first is the title and no depth-2 section exists",
				text: `# Context\n\n${RULE}# Decision\n\nWhat.\n\n# Alternatives rejected\n\nOthers.\n\n# Consequences\n\nAfter.\n`,
				expected: [
					"missing context @ # Context",
					"missing decision @ # Context",
					"missing alternatives-rejected @ # Context",
					"missing consequences @ # Context",
				],
			},
			{
				name: "two titles: the first is the title and the sections under either count",
				text: `${body(FULL.slice(0, 2))}# Another title\n\nLead.\n\n## Alternatives rejected\n\nOthers.\n\n## Consequences\n\nAfter.\n`,
				expected: [],
			},
			{
				name: "setext headings are headings",
				text: "Title\n=====\n\nLead.\n\nContext\n-------\n\nWhy.\n\nDecision\n--------\n\nWhat.\n\nAlternatives rejected\n---------------------\n\nOthers.\n\nConsequences\n------------\n\nAfter.\n",
				expected: [],
			},
			{
				name: "a heading inside a block quote or a list item is not a section",
				text: `${body(FULL.slice(0, 2))}> ## Alternatives rejected\n>\n> Others.\n\n- ## Consequences\n\n  After.\n`,
				expected: ["missing alternatives-rejected @ # Title", "missing consequences @ # Title"],
			},
			{
				name: "a heading inside a fence that never closes is code, not a section",
				text: `${body(FULL.slice(0, 3))}\`\`\`md\n## Consequences\n\nAfter.\n`,
				expected: ["missing consequences @ # Title"],
			},
		];
		for (const entry of cases) {
			it(entry.name, () => {
				assert.deepStrictEqual(briefs(decision, entry.text), entry.expected);
			});
		}
	});

	describe("the match key", () => {
		it("collapses runs of whitespace and hyphens, so spacing in a heading does not hide a section", () => {
			for (const heading of [
				"Alternatives  rejected",
				"Alternatives - rejected",
				"Alternatives--rejected",
				"alternatives \t rejected",
			]) {
				const text = body([FULL[0], FULL[1], [heading, "Others."], FULL[3]]);
				assert.deepStrictEqual(compareText(decision, text), [], heading);
			}
			// Control: another word is still another section.
			const text = body([FULL[0], FULL[1], ["Alternatives not rejected", "Others."], FULL[3]]);
			assert.deepStrictEqual(briefs(decision, text), ["missing alternatives-rejected @ # Title"]);
		});

		it("collapses a declared heading the same way", () => {
			const spaced = resolved("Doc", { sections: { a: { heading: "Why  it   works", aliases: ["Reason -- why"] } } });
			assert.deepStrictEqual(spaced.sections[0]?.slugs, ["why-it-works", "reason-why"]);
		});

		it("leaves the outline's own slugs alone: an insertion names a neighbour by the slug the outline gave it", () => {
			const text = body([FULL[0], FULL[1], ["Alternatives  rejected", "Others."]]);
			const outline = outlineOf(text);
			const own = outline.sections[0]?.children.at(-1)?.slug ?? "";
			assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(decision, outline, "consequences")).at, { after: own });
			assert.notStrictEqual(own, "alternatives-rejected");
		});
	});

	describe("a required heading that sits at another depth", () => {
		it("carries the depth it was found at, and only when there is one", () => {
			const text =
				"# Title\n\nLead.\n\n## Context\n\nWhy.\n\n### Decision\n\nWhat.\n\n## Alternatives rejected\n\nOthers.\n";
			const missing = Shape.compare(decision, outlineOf(text)).flatMap((finding) =>
				finding._tag === "missing" ? [[finding.section, finding.foundAtDepth]] : [],
			);
			assert.deepStrictEqual(missing, [
				["decision", 3],
				["consequences", undefined],
			]);
			// The key is absent, not undefined, when the heading is nowhere.
			const nowhere = Shape.compare(decision, outlineOf(text)).find(
				(finding) => finding._tag === "missing" && finding.section === "consequences",
			);
			assert.isFalse(nowhere !== undefined && "foundAtDepth" in nowhere);
			// An alias at the wrong depth counts too, and so does a second title.
			const aliased =
				"# Title\n\n## Context\n\nWhy.\n\n## Decision\n\nWhat.\n\n#### Rejected\n\nOthers.\n\n# Consequences\n\nAfter.\n";
			assert.deepStrictEqual(
				Shape.compare(decision, outlineOf(aliased)).flatMap((finding) =>
					finding._tag === "missing" ? [[finding.section, finding.foundAtDepth]] : [],
				),
				[
					["alternatives-rejected", 4],
					["consequences", 1],
				],
			);
		});
	});

	it("is a pure function of the shape and the outline", () => {
		const text = body([FULL[1], FULL[0]]);
		const outline = outlineOf(text);
		assert.deepStrictEqual(Shape.compare(decision, outline), Shape.compare(decision, outline));
		assert.deepStrictEqual(Shape.compare(decision, outline), Shape.compare(decision, outlineOf(text)));
	});
});

describe("Shape.insertion and Shape.fix", () => {
	/** Fix `id` in `text`, reparse, and return the new text. */
	const fixed = (shape: typeof decision, text: string, id: string): string => {
		const edit = Shape.fix(shape, outlineOf(text), id);
		assert.isTrue(Result.isSuccess(edit), `a fix for ${id}`);
		return applyEdit(text, Result.getOrThrow(edit));
	};

	const cases: ReadonlyArray<{
		readonly name: string;
		readonly id: string;
		readonly heading: string;
		readonly keep: ReadonlyArray<number>;
		readonly at: OutlinePlace;
	}> = [
		{
			name: "a missing first section goes before the first present one",
			id: "context",
			heading: "Context",
			keep: [1, 2, 3],
			at: { before: "decision" },
		},
		{
			name: "a missing middle section goes after the nearest earlier present one",
			id: "alternatives-rejected",
			heading: "Alternatives rejected",
			keep: [0, 1, 3],
			at: { after: "decision" },
		},
		{
			name: "a missing last section goes after the last present one",
			id: "consequences",
			heading: "Consequences",
			keep: [0, 1, 2],
			at: { after: "alternatives-rejected" },
		},
	];
	for (const entry of cases) {
		it(entry.name, () => {
			const before = body(entry.keep.map((index) => FULL[index] as (typeof FULL)[number]));
			const outline = outlineOf(before);
			assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(decision, outline, entry.id)), {
				heading: entry.heading,
				depth: 2,
				at: entry.at,
			});
			const after = fixed(decision, before, entry.id);
			const reparsed = outlineOf(after);
			// The new heading is present once, at depth 2, in the position the order gives it.
			const headings = headingsOf(reparsed);
			assert.strictEqual(headings.filter((line) => line === `2 ${entry.heading}`).length, 1);
			assert.deepStrictEqual(
				headings.filter((line) => line.startsWith("2 ")).map((line) => line.slice(2)),
				FULL.map(([heading]) => heading),
			);
			// Everything else is unchanged: the old headings, in order, plus the new one.
			assert.deepStrictEqual(
				headings.filter((line) => line !== `2 ${entry.heading}`),
				headingsOf(outline),
			);
			// What is left to report is the new section being empty.
			assert.deepStrictEqual(
				Shape.compare(decision, reparsed).map((finding) => brief(after, finding)),
				[`content ${entry.id} @ ## ${entry.heading}`],
			);
		});
	}

	it("puts a section at the end when no ordered neighbour is present, or when it is not ordered", () => {
		const none = outlineOf("# T\n\nLead.\n");
		assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(decision, none, "decision")).at, "end");
		const unordered = resolved("Doc", { sections: { notes: { heading: "Notes" } } });
		assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(unordered, outlineOf(body(FULL)), "notes")).at, "end");
		assert.strictEqual(headingsOf(outlineOf(fixed(unordered, body(FULL), "notes"))).at(-1), "2 Notes");
	});

	it("places a section by an alias heading, and by the outline's own slug of a duplicated heading", () => {
		const aliased = outlineOf(body([FULL[0], FULL[1], ["Rejected", "Others."]]));
		assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(decision, aliased, "consequences")).at, {
			after: "rejected",
		});
		// `## Context` twice: the second one's outline slug is `context-1`, and the first is the one a placement names.
		const twice = outlineOf(body([FULL[0], ["Context", "Again."], FULL[2]]));
		assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(decision, twice, "decision")).at, { after: "context" });
	});

	it("gives no insertion for a section that is present or that the shape does not declare", () => {
		const outline = outlineOf(body(FULL));
		assert.isTrue(Option.isNone(Shape.insertion(decision, outline, "context")));
		assert.isTrue(Option.isNone(Shape.insertion(decision, outline, "nope")));
		const present = Shape.fix(decision, outline, "context");
		assert.isTrue(Result.isFailure(present));
		assert.strictEqual(Result.isFailure(present) ? present.failure.reason : "", "not-missing");
		const unknown = Shape.fix(decision, outline, "nope");
		assert.strictEqual(Result.isFailure(unknown) ? unknown.failure.reason : "", "unknown-section");
		assert.include(Result.isFailure(unknown) ? unknown.failure.message : "", "Decision");
	});

	/** The tree of an outline as nested `depth text`, so a section that moved under another shows. */
	interface Tree {
		readonly heading: string;
		readonly children: ReadonlyArray<Tree>;
	}
	const treeOf = (sections: ReadonlyArray<MarkdownOutline["sections"][number]>): ReadonlyArray<Tree> =>
		sections.map((section) => ({ heading: `${section.depth} ${section.text}`, children: treeOf(section.children) }));

	it("places a section after the whole subtree of its neighbour, and before the neighbour's own subsections", () => {
		const text =
			"# Title\n\nLead.\n\n## Context\n\nWhy.\n\n### Background\n\nOne.\n\n### Prior art\n\nTwo.\n\n## Alternatives rejected\n\nOthers.\n\n### Option A\n\nThree.\n\n## Consequences\n\nAfter.\n";
		const before = treeOf(outlineOf(text).sections);
		// After the neighbour: `decision` goes after Context's two H3 children, not between them.
		const after = outlineOf(fixed(decision, text, "decision"));
		assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(decision, outlineOf(text), "decision")).at, {
			after: "context",
		});
		assert.deepStrictEqual(treeOf(after.sections), [
			{
				heading: "1 Title",
				children: [
					{
						heading: "2 Context",
						children: [
							{ heading: "3 Background", children: [] },
							{ heading: "3 Prior art", children: [] },
						],
					},
					{ heading: "2 Decision", children: [] },
					{
						heading: "2 Alternatives rejected",
						children: [{ heading: "3 Option A", children: [] }],
					},
					{ heading: "2 Consequences", children: [] },
				],
			},
		]);
		// Control: the tree before the fix is the same without the new section.
		assert.deepStrictEqual(
			before[0]?.children.map((child) => child.heading),
			["2 Context", "2 Alternatives rejected", "2 Consequences"],
		);
		// Before a neighbour that has subsections: Context is missing and Decision, which has them, follows.
		const first =
			"# Title\n\nLead.\n\n## Decision\n\nWhat.\n\n### Detail\n\nMore.\n\n## Alternatives rejected\n\nOthers.\n\n## Consequences\n\nAfter.\n";
		assert.deepStrictEqual(Option.getOrThrow(Shape.insertion(decision, outlineOf(first), "context")).at, {
			before: "decision",
		});
		assert.deepStrictEqual(
			treeOf(outlineOf(fixed(decision, first, "context")).sections)[0]?.children.map((child) => [
				child.heading,
				child.children.length,
			]),
			[
				["2 Context", 0],
				["2 Decision", 1],
				["2 Alternatives rejected", 0],
				["2 Consequences", 0],
			],
		);
	});

	describe("a document with frontmatter or CRLF line ends", () => {
		// A byte order mark is dropped by the loader's read before anything parses: the engine's test covers a BOM file.
		const LF =
			"# Title\n\nLead.\n\n## Context\n\nWhy.\n\n## Alternatives rejected\n\nOthers.\n\n## Consequences\n\nAfter.\n";
		const FRONT = "---\ntype: Decision\ntitle: Title\n---\n\n";
		const variants: ReadonlyArray<readonly [string, string]> = [
			["frontmatter", FRONT + LF],
			["CRLF", LF.replaceAll("\n", "\r\n")],
			["frontmatter and CRLF", (FRONT + LF).replaceAll("\n", "\r\n")],
		];
		for (const [name, text] of variants) {
			it(`reports on the title's own text, and the fix inserts one heading once: ${name}`, () => {
				const outline = outlineOf(text);
				const found = Shape.compare(decision, outline);
				assert.deepStrictEqual(
					found.map((finding) => finding._tag === "missing" && finding.section),
					["decision"],
				);
				// The range is over the text as given: it covers the title's heading, whatever precedes it.
				const [only] = found;
				assert.match(textAt(text, only?.range) ?? "", /^# Title/);
				const after = fixed(decision, text, "decision");
				const headings = headingsOf(outlineOf(after));
				assert.strictEqual(headings.filter((line) => line === "2 Decision").length, 1);
				assert.deepStrictEqual(
					headings.filter((line) => line !== "2 Decision"),
					headingsOf(outline),
				);
				assert.deepStrictEqual(
					Shape.compare(decision, outlineOf(after)).map((finding) => brief(after, finding).replace(/ @ .*/, "")),
					["content decision"],
				);
				// What the document had before is kept byte for byte up to the insertion, and after it.
				const at = after.indexOf("## Decision");
				assert.isAbove(at, 0);
				assert.strictEqual(after.slice(0, at), text.slice(0, at));
				assert.isTrue(after.endsWith(text.slice(text.indexOf("## Alternatives rejected"))));
			});
		}
	});

	it("offers no fix where the kit has no place, and keeps the reason", () => {
		// The document ends in an HTML comment that never closes, and the new section would go last.
		const text = "# T\n\n## Context\n\nWhy.\n\n<!-- never closed\n";
		const edit = Shape.fix(decision, outlineOf(text), "decision");
		assert.isTrue(Result.isFailure(edit));
		if (Result.isFailure(edit)) {
			assert.strictEqual(edit.failure.reason, "unclosed-html-block");
			assert.isAbove(edit.failure.message.length, 0);
		}
		// Control: the same document with the comment closed gets its fix.
		const closed = "# T\n\n## Context\n\nWhy.\n\n<!-- closed -->\n";
		assert.isTrue(Result.isSuccess(Shape.fix(decision, outlineOf(closed), "decision")));
	});
});

describe("Shape.fix over every arrangement of headings", () => {
	const HEADINGS = ["Context", "Decision", "Alternatives rejected", "Consequences", "Notes", "Rejected"] as const;
	const arrangements = (length: number): ReadonlyArray<ReadonlyArray<string>> =>
		length === 0 ? [[]] : arrangements(length - 1).flatMap((head) => HEADINGS.map((heading) => [...head, heading]));
	const ALL = [0, 1, 2, 3, 4].flatMap(arrangements);

	/** The findings over `text` other than `order` ones, as strings: what an insertion must not disturb. */
	const stable = (text: string, findings: ReadonlyArray<ShapeFinding>): ReadonlyArray<string> =>
		findings.filter((finding) => finding._tag !== "order").map((finding) => brief(text, finding).replace(/ @ .*/, ""));

	it("removes each Missing finding and adds none but the new section being empty", () => {
		let applied = 0;
		for (const sequence of ALL) {
			const text = body(sequence.map((heading) => [heading, "Text."] as const));
			// Parsed once per arrangement, and once per edit below: there are thousands of edits.
			const outline = outlineOf(text);
			const before = Shape.compare(decision, outline);
			const stableBefore = stable(text, before);
			const oldHeadings = headingsOf(outline);
			const inOrder = before.every((finding) => finding._tag !== "order");
			for (const finding of before) {
				if (finding._tag !== "missing") continue;
				const edit = Shape.fix(decision, outline, finding.section);
				// Every arrangement here has a place: no unclosed HTML, a depth-2 insertion beside depth-2 sections.
				assert.isTrue(Result.isSuccess(edit), `${sequence.join(" | ")}: ${finding.section}`);
				const after = applyEdit(text, Result.getOrThrow(edit));
				const nextOutline = outlineOf(after);
				const next = Shape.compare(decision, nextOutline);
				const stableAfter = stable(after, next);
				const label = `${sequence.join(" | ")}: ${finding.section}`;
				assert.isFalse(
					next.some((item) => item._tag === "missing" && item.section === finding.section),
					`${label}: the Missing finding stays`,
				);
				const added = stableAfter.filter((line) => !stableBefore.includes(line));
				assert.deepStrictEqual(added, [`content ${finding.section}`], label);
				assert.deepStrictEqual(
					stableBefore.filter((line) => !stableAfter.includes(line)),
					[`missing ${finding.section}`],
					label,
				);
				// A document in order stays in order: the section lands where the order says.
				if (inOrder)
					assert.isFalse(
						next.some((item) => item._tag === "order"),
						`${label}: an Order finding appears`,
					);
				// The heading is present once at depth 2, and every old heading is unchanged and in place.
				const newHeadings = headingsOf(nextOutline);
				assert.strictEqual(newHeadings.length, oldHeadings.length + 1, label);
				const heading = `2 ${decision.sections.find((candidate) => candidate.id === finding.section)?.heading}`;
				assert.strictEqual(oldHeadings.filter((line) => line === heading).length, 0, label);
				assert.strictEqual(newHeadings.filter((line) => line === heading).length, 1, label);
				assert.deepStrictEqual(
					newHeadings.filter((line) => line !== heading),
					oldHeadings,
					label,
				);
				applied++;
			}
		}
		// The domain is not vacuous: most arrangements miss a section.
		assert.isAbove(applied, 1000);
	});
});

describe("Shape over real Decision bodies, copied into fixtures", () => {
	it("has the nine copies the tests below read", () => {
		assert.deepStrictEqual(
			FIXTURE_DECISIONS.map(([file]) => file),
			[
				"access-guard-hook.md",
				"actor-allow-list.md",
				"bundle-access.md",
				"bundles-settle-flow.md",
				"declared-okf-version-gates-fallbacks.md",
				"lsp-one-bundle-per-document.md",
				"lsp-reference-transport.md",
				"mcp-one-bundle-per-call.md",
				"topical-concept-names.md",
			],
		);
	});

	it("restores each section removed from each real decision, once, at depth 2, leaving the rest as it was", () => {
		const restoredPer = new Map<string, number>();
		for (const [file, text] of FIXTURE_DECISIONS) {
			const outline = outlineOf(text);
			const present = outline.sections.flatMap((section) => section.children).filter((section) => section.depth === 2);
			for (const section of present) {
				const claimed = decision.sections.find((candidate) => candidate.slugs.includes(section.slug));
				if (claimed === undefined) continue;
				// Delete the whole section, subsections and all, then fix what that left missing.
				const cut = text.slice(0, section.range.offset) + text.slice(section.range.offset + section.range.length);
				const cutOutline = outlineOf(cut);
				const cutFindings = Shape.compare(decision, cutOutline);
				const missing = cutFindings.find((finding) => finding._tag === "missing" && finding.section === claimed.id);
				if (missing === undefined) continue; // a duplicate of it remains
				const edit = Shape.fix(decision, cutOutline, claimed.id);
				assert.isTrue(Result.isSuccess(edit), `${file}: ${claimed.id}`);
				const after = applyEdit(cut, Result.getOrThrow(edit));
				const next = outlineOf(after);
				assert.strictEqual(
					headingsOf(next).filter((line) => line === `2 ${claimed.heading}`).length,
					1,
					`${file}: ${claimed.id} appears once`,
				);
				const nextFindings = Shape.compare(decision, next);
				assert.isFalse(
					nextFindings.some((finding) => finding._tag === "missing" && finding.section === claimed.id),
					`${file}: ${claimed.id} is still missing`,
				);
				// Nothing new is reported but the empty section.
				const baseline = cutFindings.filter((finding) => finding !== missing);
				assert.deepStrictEqual(
					nextFindings.map((finding) => finding._tag).sort(),
					[...baseline.map((finding) => finding._tag), "content"].sort(),
					`${file}: ${claimed.id}`,
				);
				const wasHeadings = headingsOf(cutOutline);
				const index = headingsOf(next).indexOf(`2 ${claimed.heading}`);
				assert.deepStrictEqual(
					headingsOf(next).filter((_, position) => position !== index),
					wasHeadings,
					`${file}: ${claimed.id} left the rest alone`,
				);
				restoredPer.set(file, (restoredPer.get(file) ?? 0) + 1);
			}
		}
		// The domain is not vacuous: every copy contributed at least one section.
		assert.deepStrictEqual(
			[...restoredPer.keys()].sort(),
			FIXTURE_DECISIONS.map(([file]) => file),
		);
	});

	it("finds the copies in shape except the two without Consequences", () => {
		const outOfShape = FIXTURE_DECISIONS.flatMap(([file, text]) =>
			Shape.compare(decision, outlineOf(text)).flatMap((finding: ShapeFinding) =>
				finding._tag === "missing" ? [`${file}: ${finding.section}`] : [],
			),
		);
		assert.deepStrictEqual(outOfShape, [
			"lsp-one-bundle-per-document.md: consequences",
			"topical-concept-names.md: consequences",
		]);
		// Nothing else is reported: an extra section, and Rejected for Alternatives rejected, are in shape.
		const others = FIXTURE_DECISIONS.flatMap(([, text]) =>
			Shape.compare(decision, outlineOf(text)).filter((finding) => finding._tag !== "missing"),
		);
		assert.deepStrictEqual(others, []);
	});
});
