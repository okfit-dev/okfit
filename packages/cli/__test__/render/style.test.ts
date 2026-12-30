import { assert, describe, it } from "@effect/vitest";
import type { StyleEnvelope, StyleRuleInfo } from "@okfit/engine";
import { humanExamples, humanStyle } from "../../src/render/style.js";
import { HOSTILE_PROSE } from "../utils/hostileProfile.js";

const BASE: StyleEnvelope = {
	schema: 1,
	selected: "house/docs",
	style: { name: "house/docs", description: "Docs." },
	styles: ["house/docs", "okfit/plain"],
	note: null,
};
const BROKEN = 'the selected style "house/gone" cannot be used; okfit validate says why';

const RULE: StyleRuleInfo = {
	id: "house/to",
	title: "in order to",
	guidance: 'Write "to".',
	why: "It says no more.",
	group: { id: "house/wordiness", title: "Wordiness" },
	level: "warn",
	check: {
		kind: "word",
		word: "to",
		part: "preposition",
		meaning: "for a purpose",
		exact_case: false,
		replaces: [
			{ text: "in order to", mode: "report" },
			{ text: "so as to", mode: "advise" },
		],
		except: ["in order to scale"],
		patterns: [{ pattern: "/an effort to/iu", say: 'write "to"' }],
	},
	examples: [{ bad: "In order to see.", good: "To see.", note: "Shorter." }],
	related: [{ id: "house/use", title: "use" }],
	contrasts: [],
	styles: ["house/docs"],
	in_style: true,
};

describe("a style in words", () => {
	it("lists the groups with their rules, then the rules of no group", () => {
		const overview = {
			groups: [
				{
					id: "house/wordiness",
					title: "Wordiness",
					description: "Fewer words.",
					rules: [{ id: "house/to", title: "in order to", in_style: true }],
				},
			],
			rules: [{ id: "house/calm", title: "Calm" }],
		};
		assert.deepStrictEqual(humanStyle({ ...BASE, overview }), [
			"style: house/docs  Docs.",
			"",
			"house/wordiness  Wordiness: Fewer words.",
			"  house/to  in order to",
			"",
			"rules of no group:",
			"  house/calm  Calm",
		]);
		assert.deepStrictEqual(humanStyle({ ...BASE, overview: { ...overview, groups: [] } }).slice(2), [
			"rules:",
			"  house/calm  Calm",
		]);
	});

	it("says that no style is selected, or that the selected one cannot be used, and what can be selected", () => {
		const select = 'select one with style = "<style>" under [bundle]: house/docs, okfit/plain';
		assert.deepStrictEqual(humanStyle({ ...BASE, selected: null, style: null }), [
			"no writing style is selected",
			select,
		]);
		assert.deepStrictEqual(humanStyle({ ...BASE, selected: "house/gone", style: null, note: BROKEN }), [
			BROKEN,
			select,
		]);
		assert.deepStrictEqual(humanStyle({ ...BASE, selected: null, style: null, styles: [] }), [
			"no writing style is selected",
			"no plugin of this bundle has a style",
		]);
	});

	it("says everything of a rule", () => {
		assert.deepStrictEqual(humanStyle({ ...BASE, rule: RULE }), [
			"house/to  in order to",
			'guidance: Write "to".',
			"why: It says no more.",
			"group: house/wordiness  Wordiness",
			"level: warn",
			'checks: write "to" (preposition): for a purpose',
			'  "in order to": reported',
			'  "so as to": advice, not reported',
			'  /an effort to/iu: write "to"',
			'  correct: "in order to scale"',
			"examples:",
			"  bad:  In order to see.",
			"  good: To see.",
			"  note: Shorter.",
			"related: house/use  use",
			"styles: house/docs",
			"the bundle's style includes it",
		]);
	});

	it("says a limit, an advice and a pattern in one line each, and that the bundle's style is without the rule", () => {
		const { why: _, ...rest } = RULE;
		const bare = { ...rest, why: null, group: null, examples: [], related: [], styles: [], in_style: false };
		const checks = (check: StyleRuleInfo["check"]) => humanStyle({ ...BASE, rule: { ...bare, check } }).slice(3, -1);
		assert.deepStrictEqual(checks({ kind: "sentence-length", max_words: 20 }), [
			"checks: a sentence has at most 20 words",
		]);
		assert.deepStrictEqual(checks({ kind: "paragraph-length", max_sentences: 6 }), [
			"checks: a paragraph has at most 6 sentences",
		]);
		assert.deepStrictEqual(checks(null), ["checks: nothing, this rule only advises"]);
		assert.deepStrictEqual(checks({ kind: "pattern", except: [], patterns: [{ pattern: "/a/u", say: "b" }] }), [
			"checks: each match of a pattern",
			"  /a/u: b",
		]);
		assert.strictEqual(
			humanStyle({ ...BASE, rule: { ...bare, check: null } }).at(-1),
			"the bundle's style does not include it",
		);
	});

	it("says a group, and marks the rules that the bundle's style does not have", () => {
		const group = {
			id: "house/w",
			title: "W",
			description: null,
			rules: [
				{ id: "house/to", title: "in order to", in_style: true },
				{ id: "house/use", title: "use", in_style: false },
			],
		};
		assert.deepStrictEqual(humanStyle({ ...BASE, group }), [
			"house/w  W",
			"  house/to  in order to",
			"  house/use  use (not in the bundle's style)",
		]);
		assert.strictEqual(humanStyle({ ...BASE, style: null, group }).at(-1), "  house/use  use");
	});

	it("shows no level for a rule that reports nothing", () => {
		const lines = humanStyle({ ...BASE, rule: { ...RULE, level: null, check: null } });
		assert.isFalse(lines.some((line) => line.startsWith("level:")));
	});

	it("says that a name is a style, with the overview of the bundle's own", () => {
		const named_style = { name: "house/docs", description: "Docs.", selected: true, usable: true };
		const overview = { groups: [], rules: [{ id: "house/calm", title: "Calm" }] };
		assert.deepStrictEqual(humanStyle({ ...BASE, named_style, overview }), [
			"house/docs is a style, the one this bundle selects",
			"",
			"style: house/docs  Docs.",
			"",
			"rules:",
			"  house/calm  Calm",
		]);
		const plain = { name: "okfit/plain", description: "Plain.", selected: false, usable: true };
		assert.deepStrictEqual(humanStyle({ ...BASE, named_style: plain }), [
			"okfit/plain is a style: Plain.",
			"this bundle selects house/docs",
		]);
		assert.deepStrictEqual(
			humanStyle({ ...BASE, selected: null, style: null, named_style: { ...plain, usable: false } }),
			["okfit/plain is a style, but it cannot be used; okfit validate says why", "this bundle selects no style"],
		);
		assert.deepStrictEqual(
			humanStyle({
				...BASE,
				selected: "house/gone",
				style: null,
				note: BROKEN,
				named_style: { ...plain, name: "house/gone", selected: true, usable: false },
			}),
			[BROKEN, "house/gone is a style, the one this bundle selects"],
		);
	});

	it("says first in any answer that the selected style cannot be used", () => {
		const broken = { ...BASE, selected: "house/gone", style: null, note: BROKEN };
		assert.strictEqual(humanStyle({ ...broken, rule: RULE })[0], BROKEN);
		assert.deepStrictEqual(humanStyle({ ...broken, word: { text: "x", hits: [], note: null } }), [BROKEN]);
		assert.strictEqual(
			humanExamples({ ...broken, examples: { rules: 1, failures: [], without: [], advice_only: [] } })[0],
			BROKEN,
		);
	});

	it("says each rule that knows a word, whether the bundle's style has it, and how to read more", () => {
		const word = {
			text: "in order to",
			hits: [
				{ text: "in order to", use: "replaced", mode: "report", findings: [], rule: RULE },
				{
					text: "in order to",
					use: "replaced",
					mode: "advise",
					findings: [],
					rule: { ...RULE, id: "other/to", in_style: false },
				},
				{ text: "to", use: "preferred", mode: null, findings: [], rule: RULE },
				{
					text: "see in order to",
					use: "found",
					mode: "report",
					findings: ['"in order to": write "to" (house/to)', '"so as": write "to" (house/to)'],
					rule: RULE,
				},
				{ text: "since", use: "mentioned", mode: null, findings: [], rule: { ...RULE, check: null } },
			],
			note: null,
		} as const;
		assert.deepStrictEqual(humanStyle({ ...BASE, word }), [
			'"in order to": write "to" (house/to)',
			"  preposition: for a purpose",
			'  Write "to".',
			'"in order to": write "to", as advice (other/to)',
			"  preposition: for a purpose",
			'  Write "to".',
			"  the bundle's style does not include this rule",
			'"to": the word to write (house/to)',
			"  preposition: for a purpose",
			'  Write "to".',
			'"in order to": write "to" (house/to)',
			'"so as": write "to" (house/to)',
			"  preposition: for a purpose",
			'  Write "to".',
			'"since": in what this rule looks for: in order to (house/to)',
			'  Write "to".',
		]);
		const omit = { ...RULE, check: { ...RULE.check, word: "" } } as StyleRuleInfo;
		const hits = [{ text: "simply", use: "replaced", mode: "report", findings: [], rule: omit }] as const;
		assert.strictEqual(
			humanStyle({ ...BASE, word: { text: "simply", hits, note: null } })[0],
			'"simply": omit it (house/to)',
		);
		assert.deepStrictEqual(humanStyle({ ...BASE, word: { text: "x", hits: [], note: 'No rule names "x".' } }), [
			'No rule names "x".',
		]);
	});

	it("keeps whatever a text holds on one line", () => {
		const reference = { id: `a${HOSTILE_PROSE}`, title: HOSTILE_PROSE };
		const rule: StyleRuleInfo = {
			...RULE,
			...reference,
			guidance: HOSTILE_PROSE,
			why: HOSTILE_PROSE,
			group: reference,
			related: [reference],
			examples: [{ bad: HOSTILE_PROSE, good: HOSTILE_PROSE, note: HOSTILE_PROSE }],
			check: { kind: "pattern", except: [HOSTILE_PROSE], patterns: [{ pattern: HOSTILE_PROSE, say: HOSTILE_PROSE }] },
		};
		const overview = {
			groups: [{ ...reference, description: HOSTILE_PROSE, rules: [{ ...reference, in_style: false }] }],
			rules: [reference],
		};
		const named_style = { name: HOSTILE_PROSE, description: HOSTILE_PROSE, selected: false, usable: true };
		const hits = [{ text: HOSTILE_PROSE, use: "found", mode: "report", findings: [HOSTILE_PROSE], rule }] as const;
		const failure = {
			rule: HOSTILE_PROSE,
			example: 1,
			kind: "good",
			text: HOSTILE_PROSE,
			found: [HOSTILE_PROSE],
		} as const;
		for (const line of [
			...humanStyle({ ...BASE, rule }),
			...humanStyle({ ...BASE, overview, style: { name: HOSTILE_PROSE, description: HOSTILE_PROSE } }),
			...humanStyle({ ...BASE, style: null, selected: HOSTILE_PROSE, styles: [HOSTILE_PROSE] }),
			...humanStyle({ ...BASE, word: { text: HOSTILE_PROSE, hits, note: HOSTILE_PROSE } }),
			...humanStyle({ ...BASE, named_style, note: HOSTILE_PROSE }),
			...humanExamples({
				...BASE,
				rule,
				examples: { rules: 1, failures: [failure], without: [HOSTILE_PROSE], advice_only: [HOSTILE_PROSE] },
			}),
		]) {
			for (const code of [0x1b, 0x202e, 0x0a]) assert.notInclude(line, String.fromCodePoint(code));
		}
	});
});

describe("the examples in words", () => {
	const examplesOf = (examples: NonNullable<StyleEnvelope["examples"]>, named: Partial<StyleEnvelope> = {}) =>
		humanExamples({ ...BASE, ...named, examples });

	it("says each failure with its rule, each rule with no example, and how many there were", () => {
		assert.deepStrictEqual(
			examplesOf({
				rules: 2,
				failures: [
					{ rule: "house/to", example: 1, kind: "bad", text: "To see.", found: [] },
					{ rule: "house/to", example: 2, kind: "good", text: "In order to.", found: ['"in order to": write "to"'] },
				],
				without: ["house/use"],
				advice_only: ["house/calm"],
			}),
			[
				"house/to: example 1, bad: no finding in: To see.",
				'house/to: example 2, good: a finding in: In order to. ("in order to": write "to")',
				"note: house/use has no example",
				"2 rules with examples, 2 failures",
			],
		);
		assert.deepStrictEqual(examplesOf({ rules: 1, failures: [], without: [], advice_only: [] }), [
			"1 rule with examples, 0 failures",
		]);
	});

	it("says that the style that was named cannot be used, and counts nothing", () => {
		const named_style = { name: "okfit/plain", description: null, selected: false, usable: false };
		const none = { rules: 0, failures: [], without: [], advice_only: [] };
		assert.deepStrictEqual(examplesOf(none, { named_style }), [
			"okfit/plain is a style, but it cannot be used; okfit validate says why",
			"this bundle selects house/docs",
		]);
	});

	it("says that the one rule named reports nothing, and that a group has no rule in the style", () => {
		const none = { rules: 0, failures: [], without: [], advice_only: ["house/to"] };
		assert.deepStrictEqual(examplesOf(none, { rule: { ...RULE, check: null } }), [
			"note: house/to reports nothing, so its examples were not run",
			"0 rules with examples, 0 failures",
		]);
		const group = {
			id: "house/w",
			title: "W",
			description: null,
			rules: [{ id: "house/to", title: "to", in_style: false }],
		};
		assert.deepStrictEqual(examplesOf({ ...none, advice_only: [] }, { group }), [
			"note: the bundle's style has no rule of house/w",
			"0 rules with examples, 0 failures",
		]);
	});
});
