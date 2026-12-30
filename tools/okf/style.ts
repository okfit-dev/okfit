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

/** `find`, but not in a path, a URL, a package name, a setting or a flag. */
const inProse = (form: string, find: string): string =>
	`\\b(?=${form})(?<![/\\\\@.~:=][\\w.-]{0,60})(?<!(?:^|\\W)-[\\w-]{0,60})(?:${find})(?![\\w'’-]{0,60}(?:[/\\\\]|[.@:=]\\w))`;

/** `form` where a list of whole words does not find it: joined to another word by a hyphen, or with an apostrophe after it. */
const joined = (form: string): string => inProse(form, `(?<=\\w-)${form}\\b|${form}(?=-\\w|['’])`);

/** `form` with an apostrophe after it, straight or curly, or with "-based". */
const possessive = (form: string): RegExp => new RegExp(inProse(form, `${form}(?=['’]|-based\\b)`), "i");

interface AmericanEntry extends Pick<WordEntry, "part" | "meaning"> {
	/** The part of every form that differs, in British and in American spelling. */
	readonly root: readonly [british: string, american: string];
	/** Each form in British spelling, with a sentence that has it. */
	readonly forms: Readonly<Record<string, string>>;
	/** A sentence with a form that only the pattern finds. */
	readonly joined: string;
}

/**
 * The rule for the American spelling `word`. Its forms are a list. A pattern finds them joined to another word, and with a
 * prefix, as no list can hold them all.
 */
const american = (
	word: string,
	{ root: [british, plain], forms, joined: sentence, ...entry }: AmericanEntry,
): StyleRule => {
	const form = `(?:${Object.keys(forms).join("|")})`;
	return preferred(word, {
		group: "okfit/spelling",
		guidance: `Use the American spelling, with "${plain}" and not \`${british}\`, in every form of the word.`,
		why: "One spelling is easier to search for, and most names in code are American.",
		replaces: all("report", ...Object.keys(forms)),
		patterns: [
			{
				find: new RegExp(`${inProse("un|re", `(?:un|re-?)${form}\\b`)}|${joined(form)}`, "i"),
				say: `use the American spelling, as in "${word}"`,
			},
		],
		examples: [...Object.values(forms), sentence].map((bad) => ({ bad, good: bad.replaceAll(british, plain) })),
		...entry,
	});
};

const spelling = {
	frontmatter: preferred("frontmatter", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "The block of YAML at the top of a Markdown file.",
		guidance: "Write it as one word.",
		why: "The word names one thing, and a search finds one spelling.",
		replaces: all("report", "front matter", "front-matter"),
		patterns: [{ find: possessive("front[\\s-]matter"), say: 'write "frontmatter"' }],
		// A name is passed over in any letter case.
		except: ["Front Matter CMS"],
		examples: [
			{ bad: "The title is in the front matter.", good: "The title is in the frontmatter." },
			{ bad: "Read the front matter's first key.", good: "Read the first key of the frontmatter." },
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
		// The verb has another word, which a list cannot say.
		patterns: [
			{ find: /\b(?:allow-|white)list(?:ed|ing)\b/i, say: 'write a form of "allow"' },
			{ find: possessive("(?:allow-|white)lists?"), say: 'write "allowlist"' },
		],
		examples: [
			{ bad: "Add the host to the allow-list.", good: "Add the host to the allowlist." },
			{ bad: "Both allow-lists are empty.", good: "Both allowlists are empty." },
			{ bad: "The whitelist has two domains.", good: "The allowlist has two domains." },
			{ bad: "Two whitelists apply.", good: "Two allowlists apply." },
			{ bad: "Only an allow-listed host may connect.", good: "Only an allowed host may connect." },
			{ bad: "Avoid whitelisting a whole network.", good: "Avoid allowing a whole network." },
			{ bad: "Use a whitelist-based check.", good: "Use a check with an allowlist." },
		],
	}),
	denylist: preferred("denylist", {
		group: "okfit/spelling",
		part: "noun",
		meaning: "A list of the values that are refused, when all others are accepted.",
		guidance: 'Write the noun as one word, and use "refuse" for the verb.',
		why: "The word says what the list does, and one spelling is easier to search for.",
		replaces: all("report", "deny-list", "deny-lists", "blacklist", "blacklists"),
		patterns: [
			{ find: /\b(?:deny-|black)list(?:ed|ing)\b/i, say: 'write a form of "refuse"' },
			{ find: possessive("(?:deny-|black)lists?"), say: 'write "denylist"' },
		],
		examples: [
			{ bad: "The deny-list names three commands.", good: "The denylist names three commands." },
			{ bad: "The two deny-lists are merged.", good: "The two denylists are merged." },
			{ bad: "Put the address on the blacklist.", good: "Put the address on the denylist." },
			{ bad: "Old blacklists are deleted.", good: "Old denylists are deleted." },
			{ bad: "A blacklisted address gets no answer.", good: "A refused address gets no answer." },
			{ bad: "Try deny-listing the address.", good: "Try refusing the address." },
			{ bad: "The blacklist's last entry is old.", good: "The last entry of the denylist is old." },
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
		patterns: [{ find: new RegExp(joined("filenames?"), "i"), say: 'write "file name"' }],
		examples: [
			{ bad: "The filename must end in `.md`.", good: "The file name must end in `.md`." },
			{ bad: "Two filenames differ in one letter.", good: "Two file names differ in one letter." },
			{ bad: "Check the filename's ending.", good: "Check the ending of the file name." },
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
		patterns: [{ find: possessive("file[\\s-]systems?"), say: 'write "filesystem"' }],
		// The names are passed over in any letter case.
		except: ["File System Access API", "Network File System"],
		examples: [
			{ bad: "The file system is read-only.", good: "The filesystem is read-only." },
			{ bad: "The file system's limit is 255 characters.", good: "The limit of the filesystem is 255 characters." },
			{ bad: "Some file systems ignore letter case.", good: "Some filesystems ignore letter case." },
			{ bad: "A file-system error stops the run.", good: "A filesystem error stops the run." },
			{ bad: "It compares two file-systems.", good: "It compares two filesystems." },
		],
	}),
	lowercase: preferred("lowercase", {
		group: "okfit/spelling",
		part: "adjective",
		meaning: "Written in small letters only.",
		guidance: 'Write one word before a noun, and "in lower case" after a verb.',
		why: "One spelling of the adjective is easier to search for.",
		contrasts: ["uppercase"],
		replaces: all("report", "lower-case", "lower-cased", "lower-cases"),
		examples: [
			{ bad: "Use a lower-case name.", good: "Use a lowercase name." },
			{ bad: "The key is lower-cased.", good: "The key is written in lower case." },
			{ bad: "The function lower-cases its input.", good: "The function writes its input in lower case." },
		],
	}),
	uppercase: preferred("uppercase", {
		group: "okfit/spelling",
		part: "adjective",
		meaning: "Written in capital letters only.",
		guidance: 'Write one word before a noun, and "in upper case" after a verb.',
		why: "One spelling of the adjective is easier to search for.",
		replaces: all("report", "upper-case", "upper-cased", "upper-cases"),
		examples: [
			{ bad: "An upper-case letter starts a sentence.", good: "An uppercase letter starts a sentence." },
			{ bad: "The heading is upper-cased.", good: "The heading is written in upper case." },
			{ bad: "The template upper-cases the title.", good: "The template writes the title in upper case." },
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
	behavior: american("behavior", {
		part: "noun",
		meaning: "What a program does in a given case.",
		root: ["behaviour", "behavior"],
		forms: {
			behaviour: "The behaviour is the same on Windows.",
			behaviours: "The two behaviours differ in one case.",
			behavioural: "Two behavioural tests fail.",
			behaviourally: "The two builds are behaviourally equal.",
		},
		joined: "The project is behaviour-driven.",
	}),
	color: american("color", {
		part: "noun, verb",
		meaning: "The color of text or of a mark on a screen.",
		root: ["colour", "color"],
		forms: {
			colour: "The colour shows the severity.",
			colours: "The theme has eight colours.",
			coloured: "The report has coloured marks.",
			colouring: "The terminal does the colouring.",
			colourful: "The banner is too colourful.",
			colourless: "The output is colourless in a pipe.",
		},
		joined: "The list is colour-coded.",
	}),
	honor: american("honor", {
		part: "verb",
		meaning: "Obey a setting or a request.",
		root: ["honour", "honor"],
		forms: {
			honour: "All commands honour the setting.",
			honours: "The renderer honours the width.",
			honoured: "The flag is honoured everywhere.",
			honouring: "The client stopped honouring the header.",
			honourable: "The license asks for honourable use.",
		},
		joined: "The library has an honour-system license.",
	}),
	neighbor: american("neighbor", {
		part: "noun",
		meaning: "A concept that a link connects to this one.",
		root: ["neighbour", "neighbor"],
		forms: {
			neighbour: "A neighbour is one link away.",
			neighbours: "List the neighbours of this concept.",
			neighbouring: "It reads the neighbouring files.",
			neighbourhood: "The graph shows the neighbourhood of a node.",
			neighbourhoods: "The two neighbourhoods have no node in common.",
			neighbourly: "A neighbourly link goes both ways.",
		},
		joined: "Print the neighbour's title.",
	}),
};

/** Each verb in -ize that our text uses, without its ending, with its meaning and the sentences of {@link american}. */
const VERBS: ReadonlyArray<readonly [stem: string, entry: Pick<AmericanEntry, "meaning" | "forms" | "joined">]> = [
	[
		"recogni",
		{
			meaning: "Know what a thing is.",
			forms: {
				recognise: "The parser does not recognise the key.",
				recognises: "The editor recognises the language.",
				recognised: "The host is not recognised.",
				recognising: "The model is good at recognising names.",
			},
			joined: "The run stops at an unrecognised key.",
		},
	],
	[
		"normali",
		{
			meaning: "Write different forms of a value in one form.",
			forms: {
				normalise: "First normalise the path.",
				normalises: "The loader normalises each name.",
				normalised: "Compare the normalised paths.",
				normalising: "Try normalising the text first.",
				normalisation: "The normalisation is a separate step.",
				normalisations: "The two normalisations differ.",
			},
			joined: "Never store a non-normalised path.",
		},
	],
	[
		"seriali",
		{
			meaning: "Write a value as text that a program can read again.",
			forms: {
				serialise: "The tests serialise the config.",
				serialises: "The writer serialises each value.",
				serialised: "Print the serialised form.",
				serialising: "A cycle stops it from serialising the graph.",
				serialisation: "Test the serialisation of a date.",
				serialisations: "Compare the two serialisations.",
			},
			joined: "The re-serialised file is the same.",
		},
	],
	[
		"summari",
		{
			meaning: "Say the main points of a longer text.",
			forms: {
				summarise: "The title must summarise the change.",
				summarises: "The first line summarises the page.",
				summarised: "The results are summarised in a table.",
				summarising: "Start by summarising the report.",
				summarisation: "The summarisation of a long log takes a minute.",
				summarisations: "Both summarisations omit the date.",
			},
			joined: "Keep an unsummarised copy of the log.",
		},
	],
	[
		"initiali",
		{
			meaning: "Give something its first value or state.",
			forms: {
				initialise: "Do not initialise the store twice.",
				initialises: "The command initialises the bundle.",
				initialised: "The cache is initialised at the start.",
				initialising: "The server is initialising.",
				initialisation: "The initialisation takes one second.",
				initialisations: "Two initialisations run at the same time.",
			},
			joined: "A task reads an uninitialised value.",
		},
	],
	[
		"authori",
		{
			meaning: "Give somebody permission to do something.",
			forms: {
				authorise: "Only an owner may authorise the app.",
				authorises: "The token authorises one request.",
				authorised: "The client is not authorised.",
				authorising: "The page for authorising an app is new.",
				authorisation: "Keep the authorisation for one day.",
				authorisations: "List the authorisations of the app.",
			},
			joined: "The server refuses an unauthorised request.",
		},
	],
	[
		"organi",
		{
			meaning: "Put things in an order or in groups.",
			forms: {
				organise: "We organise the tests by package.",
				organises: "The menu organises the commands.",
				organised: "The docs are organised by task.",
				organising: "Before organising the files, make a copy.",
				organisation: "The organisation of the directories is the same.",
				organisations: "Two organisations use the app.",
			},
			joined: "The section is unorganised.",
		},
	],
	[
		"customi",
		{
			meaning: "Change something for one user or one project.",
			forms: {
				customise: "Users can customise the theme.",
				customises: "The plugin customises the menu.",
				customised: "The prompt is customised for each host.",
				customising: "The page explains customising the report.",
				customisation: "Each customisation is in one file.",
				customisations: "Remove all customisations.",
			},
			joined: "The uncustomised theme is gray.",
		},
	],
	[
		"optimi",
		{
			meaning: "Make something faster or smaller.",
			forms: {
				optimise: "Do not optimise the query yet.",
				optimises: "The compiler optimises the loop.",
				optimised: "The image is optimised for the web.",
				optimising: "Before optimising the build, measure it.",
				optimisation: "Measure each optimisation.",
				optimisations: "The two optimisations are small.",
			},
			joined: "The unoptimised build is slower.",
		},
	],
];

/** One rule for each of {@link VERBS}, so that a lookup of any of them gives the right word. */
const verbs: Readonly<Record<string, StyleRule>> = Object.fromEntries(
	VERBS.map(([stem, entry]) => [
		`${stem}ze`,
		american(`${stem}ze`, { part: "verb", root: [`${stem}s`, `${stem}z`], ...entry }),
	]),
);

const words = {
	repository: preferred("repository", {
		group: "okfit/short-forms",
		part: "noun",
		meaning: "A directory tree that git tracks, with its history.",
		guidance: "Write the word out, and write the config key `repo` as code.",
		why: "The short form is spoken language, and it is also the name of a key.",
		replaces: {},
		// Not in a longer word such as an in-repo link, in a path, in a setting or in a reference such as `repo#1`.
		patterns: [{ find: /(?<![\w./~-])repos?(?![\w/=@#-]|[.:]\w)/i, say: 'write "repository"' }],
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
		replaces: {},
		// Not before a word such as "Title", which makes a name.
		patterns: [{ find: /\bPRs?\b(?! [A-Z][a-z])/, say: 'write "pull request"' }],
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
		patterns: [{ find: possessive("symlinks?"), say: 'write "symbolic link"' }],
		examples: [
			{ bad: "The path is a symlink.", good: "The path is a symbolic link." },
			{ bad: "The symlink's target is missing.", good: "The target of the symbolic link is missing." },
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
		// There "out" belongs to the words after it.
		except: ["leave", "leaves", "leaving", "left"].flatMap((verb) =>
			["date", "sync", "scope", "order"].map((state) => `${verb} out of ${state}`),
		),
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
