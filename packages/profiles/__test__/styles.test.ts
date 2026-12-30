import { assert, describe, it } from "@effect/vitest";
import type { StyleRule } from "@okfit/core";
import { StyleBook } from "@okfit/core";
import { okfitPlugin } from "../src/okfit/plugin.js";
import { bookOf, foundIn, repeatsWithoutLimit, spellingsOf, styleProblems } from "./utils/styleRules.js";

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
		assert.lengthOf(rules, 44);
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
				"utilize",
			],
		);
		for (const text of ["folder", "since", "markdown", "leverage"]) assert.include(spellingsOf(rules, "advise"), text);
	});

	it("pass over the correct uses the patterns were measured on", () => {
		for (const text of [
			"Run okfit markdown in the directory.",
			"The markdown table of the config.",
			"Markdown files and markdown-it.",
			"It has not changed since Monday.",
			"Leverage is a term of finance.",
		]) {
			assert.deepStrictEqual(foundIn(rules, text), [], text);
		}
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
			["house/x repeats without a limit: /a+b/"],
		);
	});

	it("refuse a plugin that the contract refuses", () => {
		assert.throws(
			() => bookOf({ contract: 1, name: "house", style_rules: { x: { title: "", guidance: "" } } }),
			/refused/,
		);
	});

	it("know a repetition with a limit from one without", () => {
		for (const source of ["a*", "a+?", "(?:ab)+", "a{2,}", "[a+]*"]) assert.isTrue(repeatsWithoutLimit(source), source);
		for (const source of ["ab?", "a\\+", "[*+]", "a{2,4}", "a{3}", "(?:a|b)?\\b"]) {
			assert.isFalse(repeatsWithoutLimit(source), source);
		}
	});
});
