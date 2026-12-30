import type { StyleRule } from "@okfit/core";
import { StyleBook } from "@okfit/core";
import type { Composition } from "../../src/plugins/compose.js";
import { NOTHING_COMPOSED } from "../../src/plugins/compose.js";

/** A rule that reports `spelling` and asks for `word` in its place: `""` to omit it. */
export const wordRule = (spelling: string, word: string, level: "info" | "warn" = "warn"): StyleRule => ({
	title: spelling,
	guidance: `Not "${spelling}".`,
	level,
	check: { kind: "word", word, replaces: { [spelling]: "report" } },
});

/** A rule that allows a sentence `max_words` words. */
export const lengthRule = (max_words: number, level: "info" | "warn" = "info"): StyleRule => ({
	title: "Sentence length",
	guidance: `At most ${max_words} words.`,
	level,
	check: { kind: "sentence-length", max_words },
});

/** The book of one plugin okfit might ship, `local`, whose style `own` has every one of `rules`. */
export const ownStyle = (rules: Readonly<Record<string, StyleRule>>, description?: string): StyleBook =>
	StyleBook.of([
		{
			name: "local",
			builtin: true,
			style_rules: rules,
			styles: {
				own: {
					...(description === undefined ? {} : { description }),
					rules: Object.fromEntries(Object.keys(rules).map((name) => [name, true as const])),
				},
			},
		},
	]);

/** What a bundle is composed of whose plugins give `styles` and nothing else. */
export const withStyles = (styles: StyleBook): Composition => ({ ...NOTHING_COMPOSED, styles });

/** A rule that allows a paragraph `max_sentences` sentences. */
export const paragraphRule = (max_sentences: number, level: "info" | "warn" = "info"): StyleRule => ({
	title: "Paragraph length",
	guidance: `At most ${max_sentences} sentences.`,
	level,
	check: { kind: "paragraph-length", max_sentences },
});

/** A rule that reports what `find` matches. */
export const patternRule = (find: RegExp, say: string, level: "info" | "warn" = "warn"): StyleRule => ({
	title: "Pattern",
	guidance: `Not ${say}.`,
	level,
	check: { kind: "pattern", patterns: [{ find, say }] },
});
