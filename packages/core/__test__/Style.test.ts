import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import type { KnownPlugin } from "../src/FamilyConfig.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { Prose } from "../src/Prose.js";
import type { StyleChoice } from "../src/Style.js";
import { Style } from "../src/Style.js";
import type { ResolvedStyle } from "../src/StyleBook.js";
import { StyleBook } from "../src/StyleBook.js";
import type { StyleRule } from "../src/StyleRule.js";
import { lengthRule, ownStyle, styleRule, styledPlugin, wordRule } from "./utils/styles.js";

// The style a bundle selects: which one of a book it is, why it is none, its levels, its text, and its two checkers.

/** The one style of a plugin that has `rules`. */
const styleWith = (rules: Record<string, StyleRule>): ResolvedStyle => {
	const style = ownStyle(rules).resolve("okfit/own");
	if (style === undefined) throw new Error("the style does not resolve");
	return style;
};

describe("[bundle] style in a config", () => {
	it("core's own defaults select none, and both codes are off", () => {
		assert.isUndefined(OkfitConfig.DEFAULTS.bundle?.style);
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "style-avoid"), "off");
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "style-sentence-length"), "off");
	});

	it("refuses what is no name of a style", () => {
		assert.throws(() => Schema.decodeUnknownSync(OkfitConfig)({ bundle: { style: "Not A Name" } }), /style/);
	});
});

describe("the style a choice selects", () => {
	const simply = { simply: wordRule("", ["simply"]) };
	const sources = [
		{ ...styledPlugin("okfit", simply, "plain"), builtin: true },
		{ ...styledPlugin("house", simply, "docs"), styles: { docs: { rules: {} }, plain: { rules: {} } } },
		{ ...styledPlugin("broken", simply, "docs"), styles: { docs: { rules: { missing: true } }, fine: { rules: {} } } },
		{ ...styledPlugin("bare", {}), style_graph: () => undefined as never },
	];
	const book = StyleBook.of(sources, ["absent"]);
	const known = (name: string, loaded = true): KnownPlugin => ({
		name,
		codes: loaded ? [] : undefined,
		profiles: loaded ? [] : undefined,
	});
	const declared = [known("okfit"), known("house"), known("broken"), known("bare"), known("absent", false)];
	const nameOf = (choice: StyleChoice | undefined) => Style.resolve(book, choice)?.name;
	const said = (choice: StyleChoice | undefined) => Style.unknown(book, choice, declared).map(({ message }) => message);

	it("is none, and nothing is said, without a style and with none", () => {
		for (const choice of [undefined, {}, { style: "none" }, { profile: "house/base" }]) {
			assert.isUndefined(nameOf(choice));
			assert.deepStrictEqual(said(choice), []);
		}
	});

	it("is the plugin's own by its whole name, under any profile", () => {
		for (const profile of [undefined, "none", "software-project", "house/base", "absent/base", 7]) {
			assert.strictEqual(nameOf({ style: "okfit/plain", profile }), "okfit/plain");
			assert.strictEqual(nameOf({ style: "house/docs", profile }), "house/docs");
		}
	});

	it("is by a bare name one of the profile's plugin, then one okfit ships, and no other plugin's", () => {
		assert.strictEqual(nameOf({ style: "plain", profile: "house/base" }), "house/plain");
		assert.strictEqual(nameOf({ style: "plain", profile: "broken/base" }), "okfit/plain");
		for (const profile of [undefined, "none", "software-project"]) {
			assert.strictEqual(nameOf({ style: "plain", profile }), "okfit/plain");
			assert.isUndefined(nameOf({ style: "docs", profile }));
		}
		assert.deepStrictEqual(said({ style: "docs" }), [
			`Unknown style "docs" in bundle.style: a bare name is a style of the profile's plugin or one okfit ships; for a plugin's style write "broken/docs" or "house/docs"`,
		]);
	});

	it("is none with the reason: no such plugin, no such style, no style of the name", () => {
		assert.deepStrictEqual(said({ style: "cooking/plain" }), [
			'Unknown style "cooking/plain" in bundle.style: no plugin named "cooking" is declared in [plugins]',
		]);
		assert.deepStrictEqual(said({ style: "house/fancy" }), [
			'Unknown style "house/fancy" in bundle.style: the plugin "house" has no such style (its styles are "docs", "plain")',
		]);
		assert.lengthOf(said({ style: "constructor" }), 1);
		assert.isUndefined(nameOf({ style: "constructor" }));
		const loaded = declared.filter(({ codes }) => codes !== undefined);
		assert.match(
			Style.unknown(StyleBook.of(sources), { style: "fancy" }, loaded)[0]?.message ?? "",
			/no plugin has a style of that name \(the styles are .*"okfit\/plain"\)/,
		);
	});

	it("is none and says nothing more when its plugin did not load, or has told the problem of its rules", () => {
		for (const choice of [
			{ style: "absent/plain" },
			{ style: "plain", profile: "absent/base" },
			{ style: "broken/docs" },
			{ style: "docs", profile: "broken/base" },
			{ style: "bare/anything" },
		]) {
			assert.isUndefined(nameOf(choice), JSON.stringify(choice));
			assert.deepStrictEqual(said(choice), [], JSON.stringify(choice));
		}
		assert.strictEqual(nameOf({ style: "broken/fine" }), "broken/fine");
	});

	it("is okfit's own by a bare name under a profile whose plugin nobody declares, and the finding names that plugin", () => {
		const choice = { style: "plain", profile: "cooking/base" };
		assert.strictEqual(nameOf(choice), "okfit/plain");
		assert.deepStrictEqual(said(choice), []);
		assert.deepStrictEqual(said({ style: "docs", profile: "cooking/base" }), [
			'Unknown style "docs" in bundle.style: no plugin named "cooking" is declared in [plugins]',
		]);
	});

	it("by a bare name no loaded plugin has says where okfit looks while a declared plugin did not load", () => {
		for (const profile of [undefined, "house/base"]) {
			assert.deepStrictEqual(said({ style: "fancy", ...(profile === undefined ? {} : { profile }) }), [
				'Unknown style "fancy" in bundle.style: a bare name is looked up only in the profile\'s plugin and in the plugins okfit ships; for a style of another plugin write "<plugin>/fancy"',
			]);
		}
	});
});

describe("the levels and the text of a style", () => {
	it("a code has the highest level of the rules that report it, and none without such a rule", () => {
		const levels = (rules: Record<string, StyleRule>) => Style.levels(styleWith(rules));
		assert.deepStrictEqual(Style.levels(undefined), {});
		assert.deepStrictEqual(levels({ calm: styleRule("Calm") }), {});
		const advice = styleRule("use", { check: { kind: "word", word: "use", replaces: { utilize: "advise" } } });
		assert.deepStrictEqual(levels({ use: advice }), {});
		assert.deepStrictEqual(
			levels({
				a: wordRule("", ["simply"], { level: "warn" }),
				b: wordRule("to", ["in order to"], { level: "info" }),
				c: lengthRule(3, { level: "info" }),
			}),
			{ style_avoid: "warn", style_sentence_length: "info" },
		);
	});

	it("a paragraph limit and a pattern have no level while okfit does not look for them", () => {
		const paragraph = styleRule("Short", { check: { kind: "paragraph-length", max_sentences: 3 } });
		const pattern = styleRule("Asides", {
			check: { kind: "pattern", patterns: [{ find: /asides/, say: "an aside" }] },
		});
		assert.deepStrictEqual(Style.levels(styleWith({ paragraph, pattern })), {});
	});

	it("says the limits, then each spelling to avoid, then the guidance of every other rule", () => {
		const style = styleWith({
			calm: styleRule("Calm"),
			simply: wordRule("", ["simply"]),
			to: wordRule("to", ["in order to"]),
			length: lengthRule(40),
		});
		assert.deepStrictEqual(Style.guidance(style), [
			"Keep a sentence to at most 40 words.",
			'Avoid "in order to": write "to".',
			'Omit "simply".',
			"About Calm.",
		]);
	});
});

const proseOf = (body: string) => {
	const { concept } = Bundle.parseFile("a.md", `---\ntype: Note\ntitle: T\n---\n\n${body}`);
	if (concept === undefined) throw new Error("no concept");
	return { prose: Prose.of(concept.document), source: concept.document.source };
};

describe("Style.sentenceLength", () => {
	it("reports a sentence over the limit at its own range, and one at the limit not at all", () => {
		const { prose, source } = proseOf(
			"# One two three four five\n\nOne two three. One *two* three\nfour.\n\n- a b c d\n",
		);
		const found = Style.sentenceLength(prose, styleWith({ length: lengthRule(3) }));
		assert.deepStrictEqual(
			found.map(({ message, range }) => [message, source.slice(range.offset, range.offset + range.length)]),
			[
				["Sentence has 4 words; the limit is 3", "One *two* three\nfour."],
				["Sentence has 4 words; the limit is 3", "a b c d"],
			],
		);
	});
});

describe("Style.avoid", () => {
	const found = (body: string, ...list: ReadonlyArray<readonly [string, string]>) => {
		const { prose, source } = proseOf(body);
		const rules = Object.fromEntries(list.map(([phrase, use], at) => [`rule-${at}`, wordRule(use, [phrase])]));
		return Style.avoid(prose, styleWith(rules)).map(({ message, range }) => [
			message,
			source.slice(range.offset, range.offset + range.length),
		]);
	};

	it("finds whole words in any letter case, over markup and a line ending, headings included", () => {
		assert.deepStrictEqual(
			found(
				"# Simply put\n\nIn *order*\nto win, act. Disorderly in order total.\n",
				["in order to", "to"],
				["simply", ""],
			),
			[
				['"simply": omit it', "Simply"],
				['"in order to": write "to"', "In *order*\nto"],
			],
		);
	});

	it("passes over code, a longer word that holds the phrase, a table and a quote", () => {
		const body =
			"Run `simply` or simply-typed code. Oversimply. See simply.md.\n\n```\nsimply\n```\n\n| simply |\n| - |\n\n> simply\n";
		assert.deepStrictEqual(found(body, ["simply", ""]), []);
	});

	it("takes a phrase as text and not as a pattern, and finds one that starts or ends with a mark", () => {
		assert.deepStrictEqual(found("Say a.b or aXb, etc. and C++ too.\n", ["a.b", "x"], ["etc.", ""], ["c++", "C"]), [
			['"a.b": write "x"', "a.b"],
			['"etc.": omit it', "etc."],
			['"c++": write "C"', "C++"],
		]);
	});

	it("reports one finding where phrases overlap: the longest that starts first", () => {
		assert.deepStrictEqual(
			found("Do it in order to win.\n", ["order to win", ""], ["in order", ""], ["in order to", "to"]),
			[['"in order to": write "to"', "in order to"]],
		);
	});
});

describe("a style with nothing okfit looks for", () => {
	it("never looks at the prose", () => {
		const prose = new Proxy({} as ReturnType<typeof Prose.of>, {
			get: () => {
				throw new Error("read");
			},
		});
		const style = styleWith({ calm: styleRule("Calm") });
		assert.deepStrictEqual(Style.avoid(prose, style), []);
		assert.deepStrictEqual(Style.sentenceLength(prose, style), []);
	});
});
