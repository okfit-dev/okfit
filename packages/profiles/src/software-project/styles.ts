import type { StyleDeclaration } from "@okfit/core";

/**
 * The writing style `plain`: short sentences, and four wordy phrases to leave behind. It is this repository's own advice and
 * follows no published standard. The profile declares it and selects it for nobody; a project does with
 * `[bundle] style = "plain"`, and can change any part of it under `[styles.plain]`.
 */
export const PLAIN: StyleDeclaration = {
	description:
		"Plain technical English for a developer who was not there when the text was written and may not have English as a first language.",
	rules: {
		"sentence-length": { level: "info", max_words: 40 },
		avoid: {
			level: "warn",
			phrases: {
				"in order to": { use: "to" },
				"due to the fact that": { use: "because" },
				"at this point in time": { use: "now" },
				simply: { use: "" },
			},
		},
	},
};
