import type { StyleRule } from "@okfit/core";
import { preferred } from "./word.js";

const group = "things-and-states";

/** The group `things-and-states`. */
export const THINGS = {
	directory: preferred("directory", {
		group,
		part: "noun",
		meaning: "A place in the filesystem that contains files.",
		guidance: 'Write "directory", except in "workspace folder", which is a term of editors.',
		why: "It is the word that command-line tools use.",
		replaces: { folder: "advise" },
		examples: [{ bad: "Create a folder for the logs.", good: "Create a directory for the logs." }],
	}),
	flag: preferred("flag", {
		group,
		part: "noun",
		meaning: "A named setting on a command line that starts with a hyphen.",
		guidance: 'Write "flag" for the command line, and keep "option" for a named setting of a function.',
		why: "Two words for two things let a reader know which one you mean.",
		replaces: { option: "advise", switch: "advise" },
		examples: [{ bad: "The `--force` switch replaces the file.", good: "The `--force` flag replaces the file." }],
	}),
	limit: preferred("limit", {
		group,
		part: "noun, verb",
		meaning: "The largest amount that is allowed.",
		guidance: 'Write "limit", and give the number and its unit.',
		why: "The other words are images, and a reader might not know them.",
		contrasts: ["minimum"],
		replaces: { cap: "advise", ceiling: "advise" },
		examples: [{ bad: "Uploads have a cap of 10 MB.", good: "Uploads have a limit of 10 MB." }],
	}),
	minimum: preferred("minimum", {
		group,
		part: "noun, adjective",
		meaning: "The smallest or oldest that is accepted.",
		guidance: 'Write "minimum", unless you quote a text that says "floor".',
		why: "A floor is part of a building before it is a number.",
		replaces: { floor: "advise" },
		examples: [{ bad: "The version floor for Node is 24.", good: "The minimum version of Node is 24." }],
	}),
	issue: preferred("issue", {
		group,
		part: "noun",
		meaning: "A record of a problem or a task on the git host.",
		guidance: 'Write "issue" on a git host, and keep "ticket" for a customer support system.',
		why: "It is the word that a reader finds on the page of the git host.",
		replaces: { ticket: "advise" },
		examples: [{ bad: "Open a ticket for the slow query.", good: "Open an issue for the slow query." }],
	}),
	missing: preferred("missing", {
		group,
		part: "adjective",
		meaning: "Expected or required, but not there.",
		guidance: 'Write "missing" when something should be there, and "not given" or "not set" for an optional value.',
		why: "The word tells a reader that something is wrong.",
		contrasts: ["unset"],
		replaces: { absent: "advise", "not present": "advise", lacking: "advise" },
		examples: [
			{ bad: "The build fails if the lock file is absent.", good: "The build fails if the lock file is missing." },
		],
	}),
	unset: preferred("unset", {
		group,
		part: "adjective",
		meaning: "Has no value, of a variable or an optional key.",
		guidance: 'Write "unset" when it is fine to have no value, and say whether an empty text is one.',
		why: "The word tells a reader that nothing is wrong.",
		replaces: { absent: "advise", missing: "advise", blank: "advise" },
		examples: [
			{ bad: "If `PORT` is missing, the server uses 8080.", good: "If `PORT` is unset, the server uses 8080." },
		],
	}),
} satisfies Record<string, StyleRule>;
