import { assert, describe, it } from "@effect/vitest";
import type { StyleRule } from "@okfit/core";
import { StyleBook } from "@okfit/core";
import { okfitPlugin } from "../src/okfit/plugin.js";
import { bookOf, foundIn, repeatsTooOften, spellingsOf, styleProblems } from "./utils/styleRules.js";

// The writing-style rules okfit ships: that each is whole, that its examples prove it, and that they agree.

const book = bookOf();
const plain = book.resolve("okfit/plain");
const rules = plain?.rules ?? [];

describe("the shipped style rules", () => {
	it("are a plugin's rules with no problem, all of them in the style plain", () => {
		assert.deepStrictEqual(book.problems, []);
		assert.sameMembers(
			rules.map(({ id }) => id),
			Object.keys(okfitPlugin.style_rules ?? {}).map((name) => `okfit/${name}`),
		);
		assert.lengthOf(rules, 46);
	});

	it("each have a group, a reason and examples that prove every spelling and pattern", () => {
		assert.deepStrictEqual(styleProblems(book, "okfit/plain"), []);
	});

	it("leave no group without a rule", () => {
		assert.sameMembers(
			[...new Set(rules.map(({ group }) => group))],
			Object.keys(okfitPlugin.style_groups ?? {}).map((name) => `okfit/${name}`),
		);
	});

	it("report only what no project would write on purpose, and advise on the rest", () => {
		assert.sameMembers(
			[...spellingsOf(rules, "report")],
			[
				"and/or",
				"at this point in time",
				"due to the fact that",
				"e.g.",
				"in order to",
				"prior to",
				"simply",
				"utilise",
				"utilised",
				"utilises",
				"utilising",
				"utilize",
				"utilized",
				"utilizes",
				"utilizing",
			],
		);
		for (const text of ["folder", "since", "markdown", "leverage", "utilization"])
			assert.include(spellingsOf(rules, "advise"), text);
	});

	it("pass over the correct uses the patterns were measured on", () => {
		for (const text of [
			"Run okfit markdown in the directory.",
			"The markdown table of the config.",
			"Markdown files and markdown-it.",
			"It has not changed since Monday.",
			"Leverage is a term of finance.",
			"CPU utilization is 80%, and disk utilisation is low.",
			"The command okfit markdown rules.",
			"Its markdown language id is not set.",
			"The markdown language ID, the markdown language ids and a markdown language identifier.",
			"Okfit markdown rules are listed.",
			"The disk is over-utilized.",
			"The rules apply in order to every file, in order to each file and in order to all files.",
			"A simply typed language and a simply connected space.",
			"The same rule can be written more simply.",
			"The sum 2 + 2 and the position + 1 are numbers.",
			"The letter a + U+0301 looks like one character, and U+200B + d looks like d.",
			"C++ and the + key.",
			"The range ~5.9, the range ~4.x and the range ~4.<minor>.0 are versions, and ~/bin is a directory.",
		]) {
			assert.deepStrictEqual(foundIn(rules, text), [], text);
		}
	});

	it("find the format before each word that shows it is meant", () => {
		for (const text of [
			"A markdown document.",
			"The markdown syntax.",
			"Some markdown text.",
			"The markdown language.",
		])
			assert.deepStrictEqual(foundIn(rules, text), ['"markdown": write "Markdown" (okfit/markdown)'], text);
	});

	it("find a plus sign and a tilde that stand for a word", () => {
		const and = '"+": write "and" (okfit/and)';
		for (const text of [
			"The project uses Effect v4 + the kit.",
			"CommonMark 0.31.2 + GFM.",
			"It reads `a` + `b`.",
			"One client (path + migrator).",
		])
			assert.deepStrictEqual(foundIn(rules, text), [and], text);
		assert.deepStrictEqual(foundIn(rules, "Lint + types + tests."), [and, and]);
		for (const text of [
			"It takes ~30 seconds.",
			"A ~250-line function.",
			"It reads ~4,000 files.",
			"The count is ~60.",
		])
			assert.deepStrictEqual(foundIn(rules, text), ['"~": write "about" (okfit/about)'], text);
	});

	it("say of since what because says of it: right for a time, unclear after a comma", () => {
		assert.deepStrictEqual(foundIn(rules, "The job stops, since the token is old."), [
			'", since": write "because" for a reason; after a comma, "since" is not clear (okfit/since-for-because)',
		]);
		for (const id of ["okfit/because", "okfit/since-for-because"])
			assert.match(book.rule(id)?.guidance ?? "", /"since" for a time/, id);
	});
});

describe("the checks of the rules", () => {
	const problemsOf = (rule: Partial<StyleRule>) =>
		styleProblems(
			StyleBook.of([
				{
					name: "house",
					style_groups: { words: { title: "Words" } },
					style_rules: { x: { title: "x", guidance: "Write x.", why: "It is short.", group: "words", ...rule } },
					styles: { docs: { rules: { x: true } } },
				},
			]),
			"house/docs",
		);
	const check = { kind: "word", word: "x", replaces: { ex: "report", eks: "report" } } as const;

	it("tell each thing that can be wrong with a rule", () => {
		assert.deepStrictEqual(problemsOf({ examples: [{ bad: "An ex and an eks.", good: "An x." }], check }), []);
		assert.deepStrictEqual(problemsOf({ examples: [{ bad: "An ex.", good: "An ex." }], check }), [
			"house/x has an example with no choice: An ex.",
			"house/x has no example of eks",
			'house/x says "ex": write "x" (house/x) in: An ex.',
		]);
		assert.deepStrictEqual(problemsOf({ examples: [{ bad: "None.", good: "An x." }], check }), [
			"house/x finds nothing in: None.",
			"house/x has no example of ex",
			"house/x has no example of eks",
		]);
		assert.deepStrictEqual(problemsOf({}), ["house/x has no example"]);
		const patterns = [{ find: /a+b/, say: "write b" }];
		assert.deepStrictEqual(
			problemsOf({ examples: [{ bad: "It is aab.", good: "It is b." }], check: { kind: "pattern", patterns } }),
			["house/x repeats too often: /a+b/"],
		);
	});

	it("refuse a plugin that the contract refuses", () => {
		assert.throws(
			() => bookOf({ contract: 1, name: "house", style_rules: { x: { title: "", guidance: "" } } }),
			/refused/,
		);
	});

	it("know a small repetition from one with no limit or a limit above 100", () => {
		for (const source of ["a*", "a+?", "(?:ab)+", "a{2,}", "[a+]*", "a{101}", "a{0,101}", "a{2,}b{3}"]) {
			assert.isTrue(repeatsTooOften(source), source);
		}
		for (const source of ["ab?", "a\\+", "[*+]", "a{2,4}", "a{3}", "a{0,100}", "(?:a|b)?\\b"]) {
			assert.isFalse(repeatsTooOften(source), source);
		}
	});
});
