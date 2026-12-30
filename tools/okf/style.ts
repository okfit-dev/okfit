import type { StyleRule } from "@okfit/sdk";
import { definePlugin } from "@okfit/sdk";

// How this repository writes, over the plain-language rules okfit ships: its own terms, one spelling for each word, and
// American English. `.config/okfit.toml` declares it as the plugin `house` and selects its style `docs`. Look a rule up with
// `okfit style <rule>` or `okfit style --word <word>`, and run the examples with `okfit style --check`.
// `packages/plugin/__test__/houseStyle.test.ts` holds each rule to its examples.

type WordCheck = Extract<StyleRule["check"], { readonly kind: "word" }>;

interface WordEntry extends Omit<WordCheck, "kind" | "word">, Omit<StyleRule, "title" | "check"> {
	readonly meaning: string;
}

/** The rule that prefers `word`, with the word as its title. */
const preferred = (
	word: string,
	{ part, meaning, replaces, except = [], exact_case = false, patterns = [], ...rule }: WordEntry,
): StyleRule => ({
	title: word,
	...rule,
	check: {
		kind: "word",
		word,
		...(part === undefined ? {} : { part }),
		meaning,
		replaces,
		except,
		exact_case,
		patterns,
	},
});

/** The same decision for each of `spellings`. */
const all = <Mode extends "report" | "advise">(mode: Mode, ...spellings: ReadonlyArray<string>): Record<string, Mode> =>
	Object.fromEntries(spellings.map((spelling) => [spelling, mode]));

interface AmericanEntry extends Pick<WordEntry, "part" | "meaning" | "examples"> {
	/** Finds every other form of the British spelling. */
	readonly forms: RegExp;
	/** The letters that make the difference. */
	readonly letters: string;
}

/** The rule for the American spelling `word` of what is `british` in its plain form. */
const american = (word: string, british: string, { forms, letters, ...entry }: AmericanEntry): StyleRule =>
	preferred(word, {
		group: "okfit/spelling",
		guidance: `Use the American spelling, with ${letters}, in every form of the word.`,
		why: "One spelling is easier to search for, and most names in code are American.",
		replaces: all("report", british),
		patterns: [{ find: forms, say: `use the American spelling, as in "${word}"` }],
		...entry,
	});

const spelling = {
	frontmatter: preferred("frontmatter", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "The block of YAML at the top of a Markdown file.",
		guidance: "Write it as one word.",
		why: "The word names one thing, and a search finds one spelling.",
		replaces: all("report", "front matter", "front-matter"),
		examples: [
			{ bad: "The title is in the front matter.", good: "The title is in the frontmatter." },
			{ bad: "Add a front-matter key.", good: "Add a frontmatter key." },
		],
	}),
	allowlist: preferred("allowlist", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "A list of the only values that are accepted.",
		guidance: 'Write the noun as one word, and use "allow" for the verb.',
		why: "The word says what the list does, and one spelling is easier to search for.",
		contrasts: ["denylist"],
		replaces: all("report", "allow-list", "allow-lists", "whitelist", "whitelists"),
		patterns: [{ find: /\b(?:allow-|white)list(?:ed|ing)\b/i, say: 'write a form of "allow"' }],
		examples: [
			{ bad: "Add the host to the allow-list.", good: "Add the host to the allowlist." },
			{ bad: "Both allow-lists are empty.", good: "Both allowlists are empty." },
			{ bad: "The whitelist has two domains.", good: "The allowlist has two domains." },
			{ bad: "Two whitelists apply.", good: "Two allowlists apply." },
			{ bad: "Only an allow-listed host may connect.", good: "Only an allowed host may connect." },
		],
	}),
	denylist: preferred("denylist", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "A list of the values that are refused, when all others are accepted.",
		guidance: 'Write the noun as one word, and use "refuse" or "deny" for the verb.',
		why: "The word says what the list does, and one spelling is easier to search for.",
		replaces: all("report", "deny-list", "deny-lists", "blacklist", "blacklists"),
		patterns: [{ find: /\b(?:deny-|black)list(?:ed|ing)\b/i, say: 'write a form of "refuse" or "deny"' }],
		examples: [
			{ bad: "The deny-list names three commands.", good: "The denylist names three commands." },
			{ bad: "The two deny-lists are merged.", good: "The two denylists are merged." },
			{ bad: "Put the address on the blacklist.", good: "Put the address on the denylist." },
			{ bad: "Old blacklists are deleted.", good: "Old denylists are deleted." },
			{ bad: "A blacklisted address gets no answer.", good: "A refused address gets no answer." },
		],
	}),
	"file-name": preferred("file name", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "The name of a file, without its directory.",
		guidance: "Write it as two words.",
		why: 'It follows "directory name" and "branch name".',
		contrasts: ["filesystem"],
		replaces: all("report", "filename", "filenames"),
		examples: [
			{ bad: "The filename must end in `.md`.", good: "The file name must end in `.md`." },
			{ bad: "Two filenames differ in one letter.", good: "Two file names differ in one letter." },
		],
	}),
	filesystem: preferred("filesystem", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "The part of the operating system that stores files and directories.",
		guidance: "Write it as one word.",
		why: "The word names one thing, and the service in our code has the same spelling.",
		related: ["okfit/directory"],
		replaces: all("report", "file system", "file systems", "file-system", "file-systems"),
		examples: [
			{ bad: "The file system is read-only.", good: "The filesystem is read-only." },
			{ bad: "Some file systems ignore letter case.", good: "Some filesystems ignore letter case." },
			{ bad: "A file-system error stops the run.", good: "A filesystem error stops the run." },
			{ bad: "It compares two file-systems.", good: "It compares two filesystems." },
		],
	}),
	lowercase: preferred("lowercase", {
		group: "okfit/spelling",
		part: "adjective",
		meaning: "Written in small letters only.",
		guidance: 'Write the adjective as one word, and "in lower case" after a verb.',
		why: "One spelling of the adjective is easier to search for.",
		contrasts: ["uppercase"],
		replaces: all("report", "lower-case", "lower-cased", "lower-cases"),
		examples: [
			{ bad: "Use a lower-case name.", good: "Use a lowercase name." },
			{ bad: "The key is lower-cased.", good: "The key is made lowercase." },
			{ bad: "The function lower-cases its input.", good: "The function makes its input lowercase." },
		],
	}),
	uppercase: preferred("uppercase", {
		group: "okfit/spelling",
		part: "adjective",
		meaning: "Written in capital letters only.",
		guidance: 'Write the adjective as one word, and "in upper case" after a verb.',
		why: "One spelling of the adjective is easier to search for.",
		replaces: all("report", "upper-case", "upper-cased", "upper-cases"),
		examples: [
			{ bad: "An upper-case letter starts a sentence.", good: "An uppercase letter starts a sentence." },
			{ bad: "The heading is upper-cased.", good: "The heading is made uppercase." },
			{ bad: "The template upper-cases the title.", good: "The template makes the title uppercase." },
		],
	}),
	rerun: preferred("rerun", {
		group: "okfit/spelling",
		part: "verb, noun",
		meaning: "Run again.",
		guidance: "Write it as one word with no hyphen.",
		why: "One spelling is easier to search for.",
		contrasts: ["re-stamp"],
		replaces: all("report", "re-run", "re-runs", "re-ran", "re-running"),
		examples: [
			{ bad: "Fix the test and re-run it.", good: "Fix the test and rerun it." },
			{ bad: "The watcher re-runs the check.", good: "The watcher reruns the check." },
			{ bad: "I re-ran the job.", good: "I reran the job." },
			{ bad: "Try re-running the build.", good: "Try rerunning the build." },
		],
	}),
	"re-stamp": preferred("re-stamp", {
		group: "okfit/spelling",
		part: "verb, noun",
		meaning: "Write a new `generated.at` time or a new digest into a file.",
		guidance: "Write it with a hyphen.",
		why: "The word is our own, and the hyphen shows a reader how it is made.",
		replaces: all("report", "restamp", "restamps", "restamped", "restamping"),
		examples: [
			{
				bad: "Sync does not restamp a page that is the same.",
				good: "Sync does not re-stamp a page that is the same.",
			},
			{ bad: "It restamps the page.", good: "It re-stamps the page." },
			{ bad: "Two pages were restamped.", good: "Two pages were re-stamped." },
			{ bad: "Avoid restamping by hand.", good: "Avoid re-stamping by hand." },
		],
	}),
	"working-tree": preferred("working tree", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "The files of a repository as they are on disk now, committed or not.",
		guidance: 'Write "working tree", and keep "worktree" for an extra checkout that `git worktree` makes.',
		why: "The two are different things, and git uses these two names.",
		related: ["repository"],
		replaces: all("report", "work tree", "work tree's", "work trees", "work-tree", "work-trees"),
		examples: [
			{ bad: "The work tree has two changes.", good: "The working tree has two changes." },
			{ bad: "The work tree's state is unknown.", good: "The state of the working tree is unknown." },
			{ bad: "Both work trees are clean.", good: "Both working trees are clean." },
			{ bad: "It reads the work-tree copy.", good: "It reads the copy in the working tree." },
			{ bad: "Compare the two work-trees.", good: "Compare the two working trees." },
		],
	}),
	behavior: american("behavior", "behaviour", {
		part: "noun",
		meaning: "What a program does in a given case.",
		letters: '"or"',
		forms: /\bbehaviour(?:s|al|ally)\b/i,
		examples: [
			{ bad: "The behaviour is the same on Windows.", good: "The behavior is the same on Windows." },
			{ bad: "Two behavioural tests fail.", good: "Two behavioral tests fail." },
		],
	}),
	color: american("color", "colour", {
		part: "noun, verb",
		meaning: "The color of text or of a mark on a screen.",
		letters: '"or"',
		forms: /\bcolour(?:s|ed|ing|ful|less|-related)\b/i,
		examples: [
			{ bad: "The colour shows the level.", good: "The color shows the level." },
			{ bad: "The report has coloured marks.", good: "The report has colored marks." },
		],
	}),
	honor: american("honor", "honour", {
		part: "verb",
		meaning: "Obey a setting or a request.",
		letters: '"or"',
		forms: /\bhonour(?:s|ed|ing|able)\b/i,
		examples: [
			{ bad: "All commands honour the setting.", good: "All commands honor the setting." },
			{ bad: "The flag is honoured everywhere.", good: "The flag is honored everywhere." },
		],
	}),
	neighbor: american("neighbor", "neighbour", {
		part: "noun",
		meaning: "A concept that a link connects to this one.",
		letters: '"or"',
		forms: /\bneighbour(?:s|ing|hoods?|ly)\b/i,
		examples: [
			{ bad: "A neighbour is one link away.", good: "A neighbor is one link away." },
			{ bad: "List the neighbours of this page.", good: "List the neighbors of this page." },
		],
	}),
};

/** Each verb in -ize that our text uses: its meaning, and one example with its plain form and another. */
const VERBS: ReadonlyArray<readonly [stem: string, meaning: string, bad: string, good: string]> = [
	[
		"recogni",
		"Know what a thing is.",
		"The parser does not recognise the key, so it is an unrecognised key.",
		"The parser does not recognize the key, so it is an unrecognized key.",
	],
	[
		"normali",
		"Write different forms of a value in one form.",
		"Normalise the path, and compare the normalised paths.",
		"Normalize the path, and compare the normalized paths.",
	],
	[
		"seriali",
		"Write a value as text that a program can read again.",
		"Serialise the config, and test the serialisation.",
		"Serialize the config, and test the serialization.",
	],
	[
		"summari",
		"Say the main points of a longer text.",
		"Summarise the change in a title that summarises it well.",
		"Summarize the change in a title that summarizes it well.",
	],
	[
		"initiali",
		"Give something its first value or state.",
		"Initialise the store before a task reads an uninitialised value.",
		"Initialize the store before a task reads an uninitialized value.",
	],
	[
		"authori",
		"Give somebody permission to do something.",
		"Authorise the app, and keep the authorisation for a day.",
		"Authorize the app, and keep the authorization for a day.",
	],
	[
		"organi",
		"Put things in an order or in groups.",
		"Organise the tests by package, as the source is organised.",
		"Organize the tests by package, as the source is organized.",
	],
	[
		"customi",
		"Change something for one user or one project.",
		"Customise the theme, or remove every customisation.",
		"Customize the theme, or remove every customization.",
	],
	[
		"optimi",
		"Make something faster or smaller.",
		"Optimise the query, and measure each optimisation.",
		"Optimize the query, and measure each optimization.",
	],
];

/** One rule for each of {@link VERBS}, so that a lookup of any of them gives the right word. */
const verbs: Readonly<Record<string, StyleRule>> = Object.fromEntries(
	VERBS.map(([stem, meaning, bad, good]) => [
		`${stem}ze`,
		american(`${stem}ze`, `${stem}se`, {
			part: "verb",
			meaning,
			letters: 'a "z"',
			forms: new RegExp(`\\b(?:un|re-?)?${stem}s(?:e[sd]?|ing|ations?)\\b`, "i"),
			examples: [{ bad, good }],
		}),
	]),
);

const words = {
	repository: preferred("repository", {
		group: "okfit/short-forms",
		part: "noun",
		meaning: "A directory tree that git tracks, with its history.",
		guidance: "Write the word out, and write the config key `repo` as code.",
		why: "The short form is spoken language, and it is also the name of a key.",
		// Whole words only, so a monorepo and an in-repo link are left alone, and so is a path written without code marks.
		replaces: all("report", "repo", "repos", "repo's"),
		except: ["repo/", "repos/", ".repo", ".repos"],
		examples: [
			{ bad: "Clone the repo.", good: "Clone the repository." },
			{ bad: "Three repos use it.", good: "Three repositories use it." },
			{ bad: "See the repo's license.", good: "See the license of the repository." },
		],
	}),
	"pull-request": preferred("pull request", {
		group: "okfit/short-forms",
		part: "noun",
		meaning: "A request on a git host to review a branch and merge it.",
		guidance: "Write the words out, except in a name such as the check PR Title.",
		why: "A reader who is new to git hosts does not know the letters.",
		related: ["okfit/merge"],
		exact_case: true,
		replaces: all("report", "PR", "PRs", "PR's"),
		except: ["PR Title"],
		examples: [
			{ bad: "Open a PR for the fix.", good: "Open a pull request for the fix." },
			{ bad: "Two PRs are open.", good: "Two pull requests are open." },
			{ bad: "Read the PR's description.", good: "Read the description of the pull request." },
		],
	}),
	"symbolic-link": preferred("symbolic link", {
		group: "okfit/short-forms",
		part: "noun",
		meaning: "An entry in a directory that points to another path.",
		guidance: 'Write the words out the first time, and "link" after that when the kind is clear.',
		why: "The short form is jargon, and the full words are in the manual of every system.",
		replaces: { ...all("report", "symlink", "symlinks"), "soft link": "advise" },
		examples: [
			{ bad: "The path is a symlink.", good: "The path is a symbolic link." },
			{ bad: "It follows no symlinks.", good: "It follows no symbolic links." },
		],
	}),
	omit: preferred("omit", {
		group: "okfit/actions",
		part: "verb",
		meaning: "Do not put in a result or a list.",
		guidance:
			'Write "omit" for what a result does not have, and "not given" for an argument that the caller did not pass.',
		why: "One short verb is stronger than two words with other words between them.",
		contrasts: ["okfit/remove", "okfit/delete", "okfit/skip"],
		replaces: {
			...all("report", "leave out", "leaves out", "leaving out", "left out"),
			...all("advise", "drop", "exclude"),
		},
		examples: [
			{ bad: "Leave out the date.", good: "Omit the date." },
			{ bad: "The table leaves out empty rows.", good: "The table omits empty rows." },
			{ bad: "Consider leaving out the prefix.", good: "Consider omitting the prefix." },
			{ bad: "Private files are left out.", good: "Private files are omitted." },
		],
	}),
	decide: preferred("decide", {
		group: "okfit/actions",
		part: "verb",
		meaning: "Make a choice final.",
		guidance: 'Write "decide" for a choice, and keep "settle" for the command `okfit bundles settle`.',
		why: "Our command has the other word as its name, and it does something else.",
		contrasts: ["okfit/choose"],
		replaces: all("advise", "settle", "rule"),
		examples: [{ bad: "The team settled the name of the flag.", good: "The team decided the name of the flag." }],
	}),
};

const okf = {
	concept: preferred("concept", {
		group: "okf-terms",
		part: "noun",
		meaning: "One Markdown file in a bundle that has a `type`.",
		guidance:
			'Write "concept" for the file in a bundle, "page" for a file that is rendered from concepts, and "document" for an open file in an editor.',
		why: "It is the word of the OKF specification.",
		replaces: all("advise", "page", "document", "note", "article"),
		examples: [
			{
				bad: "Write one note for each module of the system.",
				good: "Write one concept for each module of the system.",
			},
		],
	}),
	"own-bundle": preferred("the project's own bundle", {
		group: "okf-terms",
		part: "noun phrase",
		meaning: "The bundle that the config of this project declares under `[bundle]`.",
		guidance: 'Say whose bundle it is before "own".',
		why: "In English the word needs an owner in front of it.",
		replaces: all("report", "the own bundle", "the own bundle's", "the own bundles"),
		examples: [
			{ bad: "The command writes to the own bundle.", good: "The command writes to the project's own bundle." },
			{ bad: "It lists the own bundle's concepts.", good: "It lists the concepts of the project's own bundle." },
			{ bad: "It reads the own bundles of both projects.", good: "It reads each project's own bundle." },
		],
	}),
	verify: preferred("verify", {
		group: "okf-terms",
		part: "verb",
		meaning: "Of a human: confirm that a concept is true and record it under `verified`.",
		guidance: 'Write "verify" only for what a human does to a concept, and "check" for tests, versions and commands.',
		why: "A reader must know that a person looked at the concept.",
		related: ["human"],
		contrasts: ["validate", "okfit/check"],
		replaces: all("advise", "approve", "sign off", "validate", "attest"),
		examples: [
			{ bad: "The maintainer signs off the concept.", good: "The maintainer verifies the concept." },
			{ bad: "Ask a human to approve the concept.", good: "Ask a human to verify the concept." },
		],
	}),
	validate: preferred("validate", {
		group: "okf-terms",
		part: "verb",
		meaning: "Of okfit: run the checks over a bundle.",
		guidance: 'Write "validate" for a run over a bundle, and "check" for one rule or one file.',
		why: "It is the name of the command.",
		contrasts: ["okfit/check"],
		replaces: all("advise", "verify", "lint"),
		examples: [
			{
				bad: "The CI job verifies the bundle.",
				good: "The CI job validates the bundle.",
				note: "No human is involved.",
			},
		],
	}),
	drifted: preferred("drifted", {
		group: "okf-terms",
		part: "adjective",
		meaning: "Edited after a human verified it.",
		guidance:
			'Write "drifted" for a concept that changed after its verification, and name the page when a published page differs from its sources.',
		why: "A drifted concept and a stale one need different work.",
		contrasts: ["stale"],
		replaces: all("advise", "stale", "outdated", "out of sync", "changed"),
		examples: [
			{ bad: "The edit made the verified concept stale.", good: "The edit made the verified concept drifted." },
		],
	}),
	stale: preferred("stale", {
		group: "okf-terms",
		part: "adjective",
		meaning: "Past its `stale_after` date.",
		guidance: 'Write "stale" for a concept past its date, and "out of date" for a cache, a link or a text position.',
		why: "The word is a result of the date alone, whatever the text says.",
		replaces: all("advise", "drifted", "outdated", "old", "expired"),
		examples: [{ bad: "The report lists each expired concept.", good: "The report lists each stale concept." }],
	}),
	finding: preferred("finding", {
		group: "okf-terms",
		part: "noun",
		meaning: "One problem that okfit reports, with a code and a severity.",
		guidance:
			'Write "finding" in text for a user, and keep "diagnostic" for the LSP message and the JSON field of that name.',
		why: "One noun for every result of a check lets a reader search for it.",
		related: ["severity", "okfit/report"],
		contrasts: ["okfit/issue"],
		replaces: all("advise", "diagnostic", "violation", "problem"),
		examples: [
			{ bad: "The command prints one violation for each link.", good: "The command prints one finding for each link." },
		],
	}),
	severity: preferred("severity", {
		group: "okf-terms",
		part: "noun",
		meaning: "How serious okfit considers a finding: `error`, `warn`, `info` or `off`.",
		guidance: 'Write "severity" for a finding, and keep "level" for a heading or a log.',
		why: "A heading has a level too, and okfit has rules about both.",
		replaces: all("advise", "level"),
		examples: [{ bad: "Set the level of the finding to `warn`.", good: "Set the severity of the finding to `warn`." }],
	}),
	"not-mounted": preferred("not mounted", {
		group: "okf-terms",
		part: "adjective",
		meaning: "Declared in the config, but with no files at its path.",
		guidance: 'Write "not mounted" for a declared bundle that is not on disk.',
		why: "It is a note and not an error, and the other words sound like one.",
		contrasts: ["okfit/missing"],
		replaces: all("advise", "missing", "absent", "unmounted"),
		examples: [
			{ bad: "The command passes over a missing bundle.", good: "The command skips a bundle that is not mounted." },
		],
	}),
	deny: preferred("deny", {
		group: "okf-terms",
		part: "verb",
		meaning: "Of the access guard: stop a tool call of an agent before it runs.",
		guidance: 'Write "deny" only for the access guard, and "refuse" for okfit itself.',
		why: "The word tells a reader which of the two stopped the edit.",
		contrasts: ["okfit/refuse"],
		replaces: all("advise", "refuse", "reject", "block"),
		examples: [
			{
				bad: "The guard blocks a write to the mounted bundle.",
				good: "The guard denies a write to the mounted bundle.",
			},
		],
	}),
	human: preferred("human", {
		group: "okf-terms",
		part: "noun, adjective",
		meaning: "A person, as opposed to an agent, and the kind of actor written `human:<name>`.",
		guidance: 'Write "human" when an agent is the contrast, and "user" for whoever runs the tool.',
		why: "A user can be an agent, and some steps are for a human alone.",
		replaces: all("advise", "person", "someone", "user"),
		examples: [
			{
				bad: "An agent proposes the text, and someone verifies it.",
				good: "An agent proposes the text, and a human verifies it.",
			},
		],
	}),
	key: preferred("key", {
		group: "okf-terms",
		part: "noun",
		meaning: "A name in frontmatter or config that has a value.",
		guidance:
			'Write "key" for frontmatter and config, and "field" for JSON output and for quoted text of the specification.',
		why: "It is the word that TOML and YAML use.",
		replaces: all("advise", "field", "property", "attribute"),
		examples: [{ bad: "Add the `tags` property to the frontmatter.", good: "Add the `tags` key to the frontmatter." }],
	}),
};

const style_rules = { ...spelling, ...verbs, ...words, ...okf };

export default definePlugin({
	name: "house",
	description: "How the okfit repository writes its own documents.",
	style_groups: {
		"okf-terms": {
			title: "OKF and okfit terms",
			description: "One word for each idea of the format and of this tool.",
		},
	},
	style_rules,
	styles: {
		docs: {
			description: "Plain English with this repository's own terms and American spelling.",
			extends: "okfit/plain",
			rules: Object.fromEntries(Object.keys(style_rules).map((name) => [name, true])),
		},
	},
});
