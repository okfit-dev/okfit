import type { StyleDefinition, StyleGroup, StyleRule } from "@okfit/core";
import { ACTIONS } from "./actions.js";
import { LENGTH } from "./length.js";
import { PERMISSION } from "./permission.js";
import { SPELLING } from "./spelling.js";
import { THINGS } from "./things.js";
import { WORD_CHOICE } from "./wordChoice.js";

/** The groups of the rules okfit ships. */
export const STYLE_GROUPS = {
	length: { title: "Length", description: "How long a sentence or a paragraph may be." },
	spelling: { title: "Spelling", description: "One way to spell each word." },
	"short-forms": { title: "Short forms", description: "Words to write out in full." },
	"word-choice": { title: "Word choice", description: "Small and common words, and what each one means." },
	"permission-and-possibility": {
		title: "Permission and possibility",
		description: "Three verbs with one meaning each: what is required, what is permitted and what is possible.",
	},
	actions: { title: "Actions", description: "One verb for each thing that a program or its user does." },
	"things-and-states": {
		title: "Things and states",
		description: "One name for each thing, and for the state it is in.",
	},
} satisfies Record<string, StyleGroup>;

/**
 * The writing-style rules okfit ships: words that suit any project. A choice that is a project's own, such as British or
 * American spelling, is for a plugin of that project.
 */
export const STYLE_RULES = {
	...LENGTH,
	...SPELLING,
	...WORD_CHOICE,
	...PERMISSION,
	...ACTIONS,
	...THINGS,
} satisfies Record<string, StyleRule>;

/**
 * The writing style `plain`, which has every rule above. It is this repository's own advice and follows no published
 * standard. The plugin declares it and selects it for nobody; a project does with `[bundle] style = "plain"`, and a plugin
 * of its own can extend it as `okfit/plain`.
 */
export const PLAIN: StyleDefinition = {
	description:
		"Plain technical English for a developer who was not there when the text was written and may not have English as a first language.",
	rules: Object.fromEntries(Object.keys(STYLE_RULES).map((name) => [name, true])),
};
