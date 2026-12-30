import type { StyleDefinition, StyleRule } from "@okfit/core";

/** A rule that reports `spelling` and asks for `word` in its place; `""` to leave it out. */
const instead = (spelling: string, word: string): StyleRule => ({
	title: `"${spelling}"`,
	guidance: word === "" ? `Leave out "${spelling}".` : `Write "${word}" in place of "${spelling}".`,
	check: { kind: "word", word, replaces: { [spelling]: "report" } },
});

/** The writing-style rules okfit ships. */
export const STYLE_RULES = {
	"sentence-length": {
		title: "Sentence length",
		guidance: "Keep a sentence to at most 40 words.",
		check: { kind: "sentence-length", max_words: 40 },
	},
	"in-order-to": instead("in order to", "to"),
	"due-to-the-fact-that": instead("due to the fact that", "because"),
	"at-this-point-in-time": instead("at this point in time", "now"),
	simply: instead("simply", ""),
} satisfies Record<string, StyleRule>;

/**
 * The writing style `plain`: short sentences, and four wordy phrases to leave behind. It is this repository's own advice and
 * follows no published standard. The plugin declares it and selects it for nobody; a project does with
 * `[bundle] style = "plain"`, and a plugin of its own can extend it as `okfit/plain`.
 */
export const PLAIN: StyleDefinition = {
	description:
		"Plain technical English for a developer who was not there when the text was written and may not have English as a first language.",
	rules: {
		"sentence-length": true,
		"in-order-to": true,
		"due-to-the-fact-that": true,
		"at-this-point-in-time": true,
		simply: true,
	},
};
