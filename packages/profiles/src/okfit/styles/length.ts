import type { StyleRule } from "@okfit/core";

/** The group `length`. */
export const LENGTH = {
	"sentence-length": {
		title: "Sentence length",
		guidance: "Keep a sentence to at most 40 words, and count an aside in parentheses as one word.",
		why: "A reader has to keep the start of a long sentence in mind to understand its end.",
		group: "length",
		examples: [
			{
				bad: "The command reads the config, finds each bundle that it names, checks every link in every file of each of them, and then writes a report that lists the files with a problem, the line of each problem, and the rule that found it.",
				good: "The command reads the config and finds each bundle that it names. It checks every link in every file. Then it writes a report with the file, the line and the rule of each problem.",
				note: "One sentence of 41 words becomes three.",
			},
		],
		check: { kind: "sentence-length", max_words: 40 },
	},
	"paragraph-length": {
		title: "Paragraph length",
		guidance: "Keep a paragraph to at most 8 sentences, and start a new one when the subject changes.",
		why: "A reader who looks for one fact reads the first sentence of each paragraph.",
		group: "length",
		examples: [
			{
				bad: "The build has two steps. The first compiles the source. The second writes the types. Both use a cache. The cache is on disk. It has one entry for each package. A changed file makes its entry invalid. The server reads the same cache. It starts in one second.",
				good: "The build has two steps. The first compiles the source. The second writes the types. Both use a cache.",
				note: "The cache gets a paragraph of its own.",
			},
		],
		check: { kind: "paragraph-length", max_sentences: 8 },
	},
} satisfies Record<string, StyleRule>;
