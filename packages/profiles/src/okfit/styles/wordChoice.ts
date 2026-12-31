import type { StyleRule } from "@okfit/core";
import { preferred } from "./word.js";

const group = "word-choice";

/** The group `word-choice`. */
export const WORD_CHOICE = {
	to: preferred("to", {
		group,
		part: "particle",
		meaning: "Gives the purpose of an action.",
		guidance: 'Write "to" alone before the verb.',
		why: "The longer phrases add words and no meaning.",
		replaces: { "in order to": "report", "so as to": "advise" },
		// There "order" is a sequence.
		except: ["in order to every", "in order to each", "in order to all"],
		examples: [
			{ bad: "Restart the server in order to load the new key.", good: "Restart the server to load the new key." },
		],
	}),
	before: preferred("before", {
		group,
		part: "preposition, conjunction",
		meaning: "Earlier than.",
		guidance: 'Write "before" for an earlier time.',
		why: "The short word says the same.",
		contrasts: ["after"],
		replaces: { "prior to": "report", "in advance of": "advise" },
		examples: [{ bad: "Close the editor prior to the update.", good: "Close the editor before the update." }],
	}),
	after: preferred("after", {
		group,
		part: "preposition, conjunction",
		meaning: "Later than.",
		guidance:
			'Write "after" for a later time and "when" if the second action follows immediately, and keep "once" for "one time".',
		why: '"Once" can mean "one time" or "as soon as", so a reader might read the sentence twice.',
		replaces: { once: "advise", upon: "advise", "subsequent to": "advise" },
		examples: [{ bad: "Once the tests pass, tag the commit.", good: "After the tests pass, tag the commit." }],
	}),
	because: preferred("because", {
		group,
		part: "conjunction",
		meaning: "Gives the reason.",
		guidance: 'Write "because" for a reason, and keep "since" for a time and "as" for a comparison.',
		why: '"Since" can also give a time, and "as" can also compare two things.',
		related: ["since-for-because"],
		replaces: { "due to the fact that": "report", since: "advise", as: "advise" },
		examples: [
			{
				bad: "The upload fails due to the fact that the disk is full.",
				good: "The upload fails because the disk is full.",
			},
		],
	}),
	"since-for-because": {
		title: "since, for a reason",
		guidance: 'Write "because" for a reason, and "since" for a time with no comma before it.',
		why: "The word gives a time or a reason, and a reader learns which one only at the end of the sentence.",
		group,
		examples: [
			{ bad: "The job stops, since the token has expired.", good: "The job stops because the token has expired." },
		],
		level: "info",
		check: {
			kind: "pattern",
			patterns: [{ find: /, since\b/i, say: 'write "because" for a reason; after a comma, "since" is not clear' }],
		},
	},
	now: preferred("now", {
		group,
		part: "adverb",
		meaning: "At this time.",
		guidance:
			'Write "now", or name the version or the date in a page that stays, and omit the word for what was always so.',
		why: "A reader does not know when a page was written.",
		contrasts: ["latest"],
		replaces: {
			"at this point in time": "report",
			today: "advise",
			currently: "advise",
			"at present": "advise",
		},
		examples: [{ bad: "The service is down at this point in time.", good: "The service is down now." }],
	}),
	latest: preferred("latest", {
		group,
		part: "adjective",
		meaning: "The most recent of a series that can go on.",
		guidance: 'Write "latest" when more can follow, and "last" for the final item.',
		why: '"The last release" can mean that there are no more.',
		replaces: { last: "advise", newest: "advise", "most recent": "advise" },
		examples: [
			{ bad: "Install the last version of the compiler.", good: "Install the latest version of the compiler." },
		],
	}),
	use: preferred("use", {
		group,
		part: "verb",
		meaning: "Do something with a tool, a file or a value.",
		guidance: 'Write "use" for a tool, a file or a value.',
		why: "The longer words say the same and are harder to read.",
		// Whole words, so "over-utilized" is not reported: "use" does not replace it.
		replaces: {
			utilize: "report",
			utilizes: "report",
			utilized: "report",
			utilizing: "report",
			utilise: "report",
			utilises: "report",
			utilised: "report",
			utilising: "report",
			// The noun has a meaning of its own: how much of something is in use.
			utilization: "advise",
			utilisation: "advise",
			utilizations: "advise",
			utilisations: "advise",
			leverage: "advise",
			"make use of": "advise",
		},
		examples: [
			{ bad: "Utilize the cache for large files.", good: "Use the cache for large files." },
			{ bad: "The worker utilizes two queues.", good: "The worker uses two queues." },
			{ bad: "The old key is not utilized.", good: "The old key is not used." },
			{ bad: "Try utilizing a smaller image.", good: "Try using a smaller image." },
			{ bad: "Utilise the index for a search.", good: "Use the index for a search." },
			{ bad: "The server utilises one port.", good: "The server uses one port." },
			{ bad: "Two flags are utilised here.", good: "Two flags are used here." },
			{ bad: "Avoid utilising a global variable.", good: "Avoid using a global variable." },
		],
	}),
	with: preferred("with", {
		group,
		part: "preposition",
		meaning: "In a run that has this flag or setting.",
		guidance: 'Write "with" for a flag or a setting, and keep "under" for a place.',
		why: "A file is under a directory, and a run is not under a flag.",
		related: ["flag"],
		replaces: { under: "advise" },
		examples: [
			{ bad: "Under `--quiet`, the tool prints errors only.", good: "With `--quiet`, the tool prints errors only." },
		],
	}),
	necessary: preferred("necessary", {
		group,
		part: "adjective",
		meaning: "Something fails without it.",
		guidance: "Say that a thing is necessary, and then say what fails without it.",
		why: "The image of a wall tells a reader that something breaks, but not what.",
		replaces: { "load-bearing": "advise" },
		examples: [
			{
				bad: "The empty line is load-bearing.",
				good: "The empty line is necessary: without it, the list becomes part of the paragraph.",
			},
		],
	}),
	simply: {
		title: "simply",
		guidance: "Omit the word: say what to do, and nothing about how easy it is.",
		why: "A step that is easy for the writer can be hard for the reader.",
		group,
		examples: [{ bad: "Simply add the key to the file.", good: "Add the key to the file." }],
		check: {
			kind: "word",
			word: "",
			replaces: { simply: "report" },
			except: ["simply typed", "simply connected", "more simply"],
		},
	},
} satisfies Record<string, StyleRule>;
