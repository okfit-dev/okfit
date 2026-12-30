import type { StyleSource } from "../../src/StyleBook.js";
import { StyleBook } from "../../src/StyleBook.js";
import type { StyleRule } from "../../src/StyleRule.js";

/** A rule of a style with `title`, that asks for nothing okfit looks for unless `more` says so. */
export const styleRule = (title: string, more: Partial<StyleRule> = {}): StyleRule => ({
	title,
	guidance: `About ${title}.`,
	...more,
});

/** A rule that reports each of `spellings` and asks for `word` in its place: `""` to leave it out. */
export const wordRule = (word: string, spellings: ReadonlyArray<string>, more: Partial<StyleRule> = {}): StyleRule =>
	styleRule(word === "" ? "Words to omit" : word, {
		check: { kind: "word", word, replaces: Object.fromEntries(spellings.map((text) => [text, "report"])) },
		...more,
	});

/** A rule that allows a sentence `max_words` words. */
export const lengthRule = (max_words: number, more: Partial<StyleRule> = {}): StyleRule =>
	styleRule("Sentence length", { check: { kind: "sentence-length", max_words }, ...more });

/** A plugin `name` with the style `own`, or `style`, that has every one of `style_rules`. */
export const styledPlugin = (name: string, style_rules: Record<string, StyleRule>, style = "own"): StyleSource => ({
	name,
	style_rules,
	styles: { [style]: { rules: Object.fromEntries(Object.keys(style_rules).map((id) => [id, true as const])) } },
});

/** The book of one built-in plugin, `okfit`, whose style `own` has every one of `style_rules`. */
export const ownStyle = (style_rules: Record<string, StyleRule>): StyleBook =>
	StyleBook.of([{ ...styledPlugin("okfit", style_rules), builtin: true }]);
