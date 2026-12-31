import type { StyleRule } from "@okfit/core";
import { preferred } from "./word.js";

/** The groups `spelling` and `short-forms`. */
export const SPELLING = {
	markdown: preferred("Markdown", {
		group: "spelling",
		part: "noun",
		meaning: "The text format, which is a proper name.",
		guidance: "Write the name of the format with a capital letter, and a command or a setting of that name as code.",
		why: "A small letter makes the name look like a command.",
		exact_case: true,
		replaces: { markdown: "advise" },
		// Only before a word that shows the format is meant, and in no command `okfit markdown` or `markdown` language id.
		patterns: [
			{
				find: /(?<!\b[Oo]kfit )\bmarkdown(?= (?:files?|documents?|text|body|syntax|formatting|rules?|bullets?|language(?! (?:[Ii][Dd]s?|identifiers?)\b)|LSP)\b)/,
				say: 'write "Markdown"',
			},
		],
		examples: [{ bad: "The linter reads every markdown file.", good: "The linter reads every Markdown file." }],
	}),
	"for-example": preferred("for example", {
		group: "short-forms",
		part: "phrase",
		meaning: "Introduces one case of several.",
		guidance: 'Write the phrase out, and write "that is" when you say the same thing in other words.',
		why: "Many readers confuse the two Latin short forms.",
		replaces: { "e.g.": "report", eg: "advise" },
		examples: [
			{
				bad: "Some commands need a network, e.g. the install command.",
				good: "Some commands need a network, for example the install command.",
			},
		],
	}),
	or: preferred("or", {
		group: "short-forms",
		part: "conjunction",
		meaning: "One, the other or both.",
		guidance: 'Write "or" alone, and add "or both" when a reader could think that only one is possible.',
		why: "A slash between two words does not say how they relate.",
		replaces: { "and/or": "report" },
		examples: [{ bad: "Pass a name and/or a path.", good: "Pass a name, a path, or both." }],
	}),
	and: preferred("and", {
		group: "short-forms",
		part: "conjunction",
		meaning: "Joins two things.",
		guidance: 'Write "and" between two things, and keep the plus sign for a sum and for characters that are joined.',
		why: "A plus sign does not say whether the two things are used together, one after the other or as one.",
		replaces: {},
		// Not beside a whole number or a code point: that is a sum, or characters joined to one text. Nor where the text is
		// about the symbol, as in "the + key".
		patterns: [
			{
				find: /(?<=\s)(?<!(?:^|\s)(?:\d{1,9}|U\+[\dA-F]{4,6})\s)\+(?=\s)(?!\s(?:\d|U\+|(?:signs?|keys?|characters?|symbols?|operators?|buttons?)\b))/,
				say: 'write "and"',
			},
		],
		examples: [{ bad: "The page needs a title + a description.", good: "The page needs a title and a description." }],
	}),
	about: preferred("about", {
		group: "short-forms",
		part: "adverb",
		meaning: "Near a number, but not exactly it.",
		guidance: 'Write "about" before a number that is not exact.',
		why: "Before a number, a tilde can also mean a range of versions.",
		replaces: {},
		// Not before a version, such as `~5.9`, `~4.x` or `~4.<minor>.0`, whose tag is no text.
		patterns: [{ find: /(?<![\w/~^.=])~(?=\d{1,9}(?!\d|\.[\dx*.]))/, say: 'write "about"' }],
		examples: [{ bad: "The scan takes ~30 seconds.", good: "The scan takes about 30 seconds." }],
	}),
} satisfies Record<string, StyleRule>;
