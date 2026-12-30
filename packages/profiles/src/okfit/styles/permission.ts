import type { StyleRule } from "@okfit/core";
import { preferred } from "./word.js";

const group = "permission-and-possibility";

/** The group `permission-and-possibility`. */
export const PERMISSION = {
	must: preferred("must", {
		group,
		part: "verb",
		meaning: "Is required, with no choice.",
		guidance: 'Write "must" for a requirement, and "should" only for advice that a reader can decline.',
		why: "One word for every requirement lets a reader search for all of them.",
		contrasts: ["may", "can"],
		replaces: {
			"has to": "advise",
			"needs to": "advise",
			shall: "advise",
			"is required to": "advise",
			"it is mandatory to": "advise",
		},
		examples: [{ bad: "The token needs to have write access.", good: "The token must have write access." }],
	}),
	may: preferred("may", {
		group,
		part: "verb",
		meaning: "Has permission to.",
		guidance: 'Write "may" for permission only, and "might not" for something that possibly does not happen.',
		why: '"May not" can forbid something or call it uncertain, and a reader cannot tell which.',
		contrasts: ["can"],
		replaces: { "is allowed to": "advise", "is authorized to": "advise", can: "advise" },
		examples: [
			{
				bad: "Only an owner can approve a release.",
				good: "Only an owner may approve a release.",
				note: "The rule is about permission, not about what the tool makes possible.",
			},
		],
	}),
	can: preferred("can", {
		group,
		part: "verb",
		meaning: "Is able to, or is possible.",
		guidance: 'Write "can" for what is possible, and "might" when the result is uncertain.',
		why: 'With "may" kept for permission, a reader knows immediately which of the two you mean.',
		replaces: { may: "advise", "is able to": "advise", "has the ability to": "advise" },
		examples: [
			{ bad: "The parser is able to read a file of 2 GB.", good: "The parser can read a file of 2 GB." },
			{ bad: "A slow disk may cause a timeout.", good: "A slow disk can cause a timeout." },
		],
	}),
} satisfies Record<string, StyleRule>;
