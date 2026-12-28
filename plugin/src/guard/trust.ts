import type { ShellScript, ShellSegment, ShellWord } from "@effected/shell";
import { ShellCommand, ShellSyntax } from "@effected/shell";
import { Option } from "effect";
import type { Deadline } from "./deadline.js";
import { noDeadline } from "./deadline.js";
import { startsNoNamedProgram } from "./inert.js";

/**
 * What the profile-code grant guard refuses: an agent granting profile code, which only the user may do.
 *
 * - `trust`: a shell command that runs `okfit trust`, in any spelling the parser resolves, without `--list` or `--dry-run`.
 * - `trusted-roots`: a shell command that assigns `OKFIT_TRUSTED_ROOTS`, the variable that grants profile code to every
 *   okfit run it reaches.
 * - `too-long`: an assignment with a word too long to read, which the guard refuses instead of skipping.
 */
export type TrustFinding = "trust" | "trusted-roots" | "too-long";

/** A finding with the words of the command that made it, as written there (none for `too-long`). They are untrusted text. */
export interface TrustMatch {
	readonly finding: TrustFinding;
	readonly words: ReadonlyArray<string>;
}

/**
 * The longest word of an assigning segment (`export`, `declare`, `env`, …) the guard judges. A longer one is refused: no
 * real assignment needs it, and a word that long can hide the variable's name behind work the guard cannot afford.
 */
export const MAX_ASSIGNING_WORD = 8192;

const VARIABLE = "OKFIT_TRUSTED_ROOTS";

const HAND_OVER =
	"Give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.";

const ONLY_TEXT =
	"If the words are only text in this command (a note, a commit message, a test), write them to a file with your file tool, not with the shell, and give the command that file.";

const TOO_LONG_REASON = [
	"okfit: refusing to run this command unchecked.",
	"A word of an assignment in it is too long for the profile-code grant check to read, and only the user grants profile code.",
	"Split it into smaller commands, or give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.",
].join("\n");

/** The most characters of one matched word a refusal shows. */
const MAX_SHOWN_WORD = 40;

/**
 * The part of a matched word that can be shown. One shaped like an assignment or an address may hold a secret (`https://u:pw@h/$x`,
 * `TOKEN=…$x`), so only the variable in it is, or the last part of its path.
 */
const publicPart = (word: string): string => {
	if (!/[=:]/.test(word)) return word;
	if (!/[$`]/.test(word)) return baseName(word).replace(/["']/g, "");
	const name = /(?<!\\)\$\{?([A-Za-z_][A-Za-z0-9_]*)/.exec(word)?.[1];
	return name === undefined ? "$..." : `$${name}`;
};

/**
 * A matched word as a refusal shows it: printable ASCII with no backtick, everything else a `?`, and cut short. It is the command's
 * own text, so it must not be able to look like the end of the quotation or a line of the refusal.
 */
const shown = (word: string): string => {
	const text = publicPart(word);
	return `\`${text.slice(0, MAX_SHOWN_WORD).replace(/[^ -_a-~]/g, "?")}${text.length > MAX_SHOWN_WORD ? "..." : ""}\``;
};

/**
 * The refusal text for a finding: its lines joined by a newline, no trailing newline. It says the user grants profile code, tells
 * the agent to hand over the command in a bash code block and, but for `too-long`, to write text that is only data with its file
 * tool. A last line quotes the words that matched, when they are given.
 */
export const trustDenyReason = (finding: TrustFinding, words: ReadonlyArray<string> = []): string =>
	[
		sentences(finding),
		...(words.length > 0
			? [`Matched in the command (its own text, quoted): ${words.map(shown).join(", then ")}.`]
			: []),
	].join("\n");

const sentences = (finding: TrustFinding): string =>
	finding === "too-long"
		? TOO_LONG_REASON
		: finding === "trust"
			? [
					"okfit: refusing to run `okfit trust`.",
					"Profile code runs with the user's permissions, so only the user grants it: an agent must not grant it, on its own or when asked to.",
					`${HAND_OVER} \`okfit trust --list\` and \`okfit trust --dry-run\` are allowed.`,
					ONLY_TEXT,
				].join("\n")
			: [
					`okfit: refusing to set ${VARIABLE}.`,
					"It grants profile code to every okfit run it reaches, with no review, so only the user sets it: an agent must not grant profile code, on its own or when asked to.",
					HAND_OVER,
					ONLY_TEXT,
				].join("\n");

/** How many nested command strings (`bash -c`, `eval`, a heredoc fed to a shell) are followed. */
const MAX_NESTING = 8;

/** The shells and `eval`, whose command string is parsed in turn. */
const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ksh", "eval"]);

/** A word naming a shell in a command string, whose standard input may then be a script. */
const NAMES_SHELL = /(?:^|[^\w-])(?:bash|sh|zsh|dash|ksh)(?![\w-])/;

/**
 * Commands that run a command line given as one argument, in another shell or on another machine (`fish -c '…'`,
 * `su -c '…'`, `ssh host '…'`, `expect -c '…'`, `busybox sh -c '…'`): every argument with a blank in it is read as a command
 * string. `@effected/shell` reads the string of the POSIX shells (`SHELLS`) itself and of no other command.
 */
const STRING_RUNNERS: ReadonlySet<string> = new Set([
	"fish",
	"csh",
	"tcsh",
	"su",
	"runuser",
	"ssh",
	"expect",
	"busybox",
	"script",
	"watch",
	"doas",
	"sg",
]);

/** Commands that only read or print their arguments, so a word of theirs naming okfit runs nothing. */
const READERS: ReadonlySet<string> = new Set([
	"grep",
	"egrep",
	"fgrep",
	"zgrep",
	"rg",
	"ag",
	"ack",
	"ugrep",
	"cat",
	"zcat",
	"tac",
	"nl",
	"less",
	"more",
	"bat",
	"ls",
	"head",
	"tail",
	"wc",
	"diff",
	"which",
	"whereis",
	"type",
	"man",
]);

/** Subcommands of `git` that only read and print: their words are patterns, revisions and paths, never a command. */
const GIT_READERS: ReadonlySet<string> = new Set([
	"grep",
	"log",
	"show",
	"diff",
	"blame",
	"shortlog",
	"describe",
	"status",
	"ls-files",
	"ls-tree",
	"cat-file",
	"rev-list",
	"reflog",
]);

/** Global options of `git` that take a value in the next word. */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-C",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--super-prefix",
	"--attr-source",
	"--shallow-file",
	"--config-env",
]);

/**
 * Whether a segment is a `git` that only reads: a reader subcommand, no `-c` or `--config-env` before it (a config value can
 * name a pager, an editor or an alias that runs a command), no word before it that cannot be read, and for `grep` no `-O` (which
 * opens the matches in a program).
 */
const gitReads = (words: ReadonlyArray<string | undefined>): boolean => {
	for (let i = 1; i < words.length; i++) {
		const word = words[i];
		if (word === undefined) return false;
		if (word === "-c" || /^-c./.test(word) || word.startsWith("--config-env")) return false;
		if (word.startsWith("-")) {
			if (GIT_VALUE_OPTIONS.has(word)) i++;
			continue;
		}
		if (!GIT_READERS.has(word)) return false;
		return !(
			word === "grep" &&
			words.slice(i + 1).some((arg) => arg !== undefined && /^(?:-O|--open-files-in-pager)/.test(arg))
		);
	}
	return false;
};

/**
 * Subcommands of `gh` that pass their words to GitHub or print them: a word such as the repository `okfit-dev/okfit` is no
 * command. Words after `--` are not covered (`gh repo clone x -- -c core.sshCommand=…` hands them to git). Left out are `codespace` (which runs a command on another machine), `alias`,
 * `extension` and any name that may be an extension's.
 */
const GH_REQUESTS: ReadonlySet<string> = new Set([
	"api",
	"browse",
	"issue",
	"label",
	"pr",
	"release",
	"repo",
	"run",
	"search",
	"workflow",
]);

/**
 * The index of a `git`'s subcommand, the first word after its global options; the number of words when there is none, or when a
 * word before it cannot be read.
 */
const gitSubcommandAt = (words: ReadonlyArray<string | undefined>): number => {
	let at = 1;
	for (let word = words[at]; word !== undefined; word = words[at]) {
		if (!word.startsWith("-")) return at;
		at += GIT_VALUE_OPTIONS.has(word) || word === "-c" ? 2 : 1;
	}
	return words.length;
};

/**
 * Subcommands git defines and that start no program their arguments name, but for `GIT_PROGRAM_OPTION`. Git ignores an alias with the name of one, so what
 * follows is an argument however the aliases are set (a config file, `GIT_CONFIG_*`, an earlier `git config`).
 */
const GIT_BUILTINS: ReadonlySet<string> = new Set([
	...GIT_READERS,
	"add",
	"apply",
	"branch",
	"checkout",
	"cherry-pick",
	"clean",
	"commit",
	"fetch",
	"init",
	"ls-remote",
	"merge",
	"mv",
	"pull",
	"push",
	"remote",
	"reset",
	"restore",
	"revert",
	"rm",
	"stash",
	"switch",
	"tag",
	"worktree",
]);

/** A `git` word that sets a config value for this run: `-c k=v`, `-ck=v`, `--config-env k=VAR`, `--config-env=k=VAR`. */
const GIT_CONFIG_WORD = /^(?:-c|--config-env(?:=|$))/;

/**
 * An option of `push`, `fetch`, `pull` or `ls-remote` that names a program git starts: `--receive-pack`, `--exec`,
 * `--upload-pack` and every abbreviation git takes for one. Some other options match too, which only keeps the strict reading.
 */
const GIT_PROGRAM_OPTION = /^--(?:rec|e|u)/;

/**
 * The words of a `git` with the directories its global options name (`-C ~/work/okfit`, `--git-dir=/w/okfit`) blanked, so none
 * is taken for the CLI. Nothing is blanked when a config value is set before the subcommand, or when the subcommand is not one of
 * `GIT_BUILTINS`: it can be an alias, which can reach the CLI in ways this file does not follow, so every word counts then.
 * The same holds for an option that names a program, which git runs with the repository's name added.
 */
const withoutGitDirectories = (words: ReadonlyArray<string | undefined>): ReadonlyArray<string | undefined> => {
	const end = gitSubcommandAt(words);
	if (
		!GIT_BUILTINS.has(words[end] ?? "") ||
		words.slice(1, end).some((word) => GIT_CONFIG_WORD.test(word ?? "")) ||
		words.slice(end + 1).some((word) => GIT_PROGRAM_OPTION.test(word ?? ""))
	)
		return words;
	return words.map((word, i) =>
		i > 0 && i < end && (GIT_VALUE_OPTIONS.has(words[i - 1] ?? "") || GIT_VALUE_OPTIONS.has(word?.split("=")[0] ?? ""))
			? ""
			: word,
	);
};

/** Readers that also print their words: harmless for `okfit trust`, not for a line they append to a shell's rc file. */
const PRINTERS: ReadonlySet<string> = new Set(["echo", "printf"]);

/** Commands that start another program from their code-string options, read loosely. */
const INTERPRETERS: ReadonlySet<string> = new Set([
	"node",
	"nodejs",
	"python",
	"python3",
	"ruby",
	"perl",
	"php",
	"deno",
	"bun",
	"tsx",
	"ts-node",
]);

/** Package-manager runners: with a word they cannot read, an `okfit`-naming word may be hidden in it. */
const RUNNERS: ReadonlySet<string> = new Set(["pnpm", "npm", "npx", "pnpx", "yarn", "bun", "bunx", "dlx"]);

/** The assignment builtins and `env`, whose operands are `NAME=value` words. */
const ASSIGNERS: ReadonlySet<string> = new Set(["export", "declare", "typeset", "readonly", "local", "env"]);

/** Subcommands of `okfit` other than `trust`: a `trust` word after one of them is its operand, not a subcommand. */
const OTHER_SUBCOMMANDS: ReadonlySet<string> = new Set([
	"validate",
	"init",
	"context",
	"verify",
	"sync",
	"lint",
	"graph",
	"stale",
	"query",
	"mv",
	"bundles",
	"new",
	"untrust",
]);

const baseName = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

const stripExtension = (name: string): string => name.replace(/\.(?:[cm]?[jt]s|cmd|exe|ps1|bat)$/i, "");

/** A Windows spelling of an executable (`okfit.exe`, `okfit.CMD`, `okfit.ps1`), whose name is read without regard to case. */
const WINDOWS_NAME = /\.(?:cmd|exe|ps1|bat)$/i;

/** Directories of the okfit package, in the path of a script an interpreter runs. */
const PACKAGE_DIRECTORIES: ReadonlyArray<string> = [
	"node_modules/okfit/",
	"@okfit/cli/",
	"@okfit/plugin/",
	"packages/cli/",
	"packages/plugin/",
];

/** Whether a word is a script file inside the okfit package, wherever the package is installed (or the repository's CLI source). */
const underOkfitPackage = (word: string): boolean => {
	if (!/\.[cm]?[jt]s$/.test(word)) return false;
	const padded = `/${word}`;
	return PACKAGE_DIRECTORIES.some((directory) => padded.includes(`/${directory}`));
};

/**
 * Whether a word names the okfit CLI: `okfit` (with a version, by any path), its published packages (`@okfit/cli`,
 * `@okfit/plugin`), or the entry file of one of them (`bin.ts`, `okfit.js`).
 */
const namesOkfit = (word: string): boolean => {
	if (/^(?:npm:|jsr:)?(?:okfit|@okfit\/(?:cli|plugin))(?:@[^/\s]+)?$/.test(word)) return true;
	const named = baseName(word);
	const base = stripExtension(named);
	if (base === "okfit" || (WINDOWS_NAME.test(named) && base.toLowerCase() === "okfit")) return true;
	return base === "bin" && /(?:^|\/)(?:@okfit\/(?:cli|plugin)|packages\/(?:cli|plugin))\//.test(word);
};

/**
 * Whether a word is a script in the tests of okfit's own CLI source (`packages/cli/__test__/e2e/utils/okfit.ts`). It is not the
 * CLI, whatever it is called. A `..` can lead out of the tests, so such a path does not count.
 */
const isOwnTestFile = (word: string): boolean =>
	/(?:^|\/)packages\/(?:cli|plugin)\/__test__\/.*\.[cm]?[jt]s$/.test(word) && !word.includes("../");

/** The negated and `=`-valued spellings of the read-only options, which never count. */
const NEGATED_READ_ONLY = /^--(?:no-)?(?:list|dry-run)=|^--no-(?:list|dry-run)$/;

/**
 * Whether the words from an index on make `okfit trust` read-only: an exact `--list` or `--dry-run`, and none of its negated or
 * `=`-valued spellings, or an exact `--help` or `-h` before any `--`. Answers for every index from two backward passes, so asking at each `okfit` word of a long command costs
 * one scan in all, not one per word.
 */
const readOnlyFrom = (words: ReadonlyArray<string | undefined>): ((from: number) => boolean) => {
	const flag = new Array<boolean>(words.length + 1).fill(false);
	const negated = new Array<boolean>(words.length + 1).fill(false);
	const help = new Array<boolean>(words.length + 1).fill(false);
	for (let i = words.length - 1; i >= 0; i--) {
		const word = words[i];
		flag[i] = flag[i + 1] === true || word === "--list" || word === "--dry-run";
		negated[i] = negated[i + 1] === true || (word !== undefined && NEGATED_READ_ONLY.test(word));
		// `--help` and `-h` print the usage and stop, before any flag is acted on; one after `--` is an operand, not the flag.
		help[i] = word === "--" ? false : word === "--help" || word === "-h" || help[i + 1] === true;
	}
	return (from) => (flag[from] === true && negated[from] !== true) || help[from] === true;
};

/** The options that make `okfit trust` read-only. */
const readOnly = (words: ReadonlyArray<string | undefined>): boolean => readOnlyFrom(words)(0);

/**
 * Whether the words from an index on, taken as what follows an `okfit` word, run `trust`: the first operand is `trust`, or is a
 * word that cannot be read, or is not one of the other subcommands (then a later `trust` still counts: it may be a flag's value,
 * as in `--config x trust`). A read-only spelling answers no. The answer for every index comes from one backward pass over the
 * scan's four states (options ended or not, next word skipped or not), so a command of many `okfit` words costs one scan.
 */
const runsTrustFrom = (words: ReadonlyArray<string | undefined>): ((from: number) => boolean) => {
	const count = words.length;
	const answer = new Uint8Array((count + 1) * 4);
	for (let at = count - 1; at >= 0; at--) {
		const word = words[at];
		for (let ended = 0; ended < 2; ended++) {
			// The next word is a flag's value: skipped, whatever it is.
			answer[at * 4 + ended * 2 + 1] = answer[(at + 1) * 4 + ended * 2] as number;
			let value: number;
			if (word === undefined) value = 1;
			else if (ended === 0 && word === "--") value = answer[(at + 1) * 4 + 2] as number;
			else if (ended === 0 && word.startsWith("-"))
				value = answer[(at + 1) * 4 + (word === "--audience" ? 1 : 0)] as number;
			else if (word === "trust") value = 1;
			else if (OTHER_SUBCOMMANDS.has(word)) value = 0;
			else value = answer[(at + 1) * 4 + ended * 2] as number;
			answer[at * 4 + ended * 2] = value;
		}
	}
	const readOnlyAt = readOnlyFrom(words);
	return (from) => answer[from * 4] === 1 && !readOnlyAt(from);
};

/** The literal text of a word, or `undefined` when the shell would expand it. */
const literalOf = (word: ShellWord): string | undefined => Option.getOrUndefined(word.literal);

/**
 * The text of a word after the shell's quote removal: a quoted run keeps its characters, a backslash keeps the one after it
 * (inside double quotes only before `$`, a backtick, `"`, `\` or a newline). `export OKFIT_TRUSTED_RO''OTS=x` assigns the
 * variable once the builtin sees the word, so the name is judged after this, as well as as written. One scan, no expansion.
 */
const unquote = (text: string): string => {
	if (!text.includes("'") && !text.includes('"') && !text.includes("\\")) return text;
	const out: Array<string> = [];
	let quote: "'" | '"' | undefined;
	for (let i = 0; i < text.length; i++) {
		const char = text[i] as string;
		if (quote === "'") {
			if (char === "'") quote = undefined;
			else out.push(char);
		} else if (char === "\\") {
			const next = text[i + 1];
			if (next === undefined) break;
			if (quote === '"' && !'$`"\\\n'.includes(next)) out.push(char);
			out.push(next);
			i++;
		} else if (char === "'" && quote === undefined) {
			quote = "'";
		} else if (char === '"') {
			quote = quote === '"' ? undefined : '"';
		} else {
			out.push(char);
		}
	}
	return out.join("");
};

/** `OKFIT_TRUSTED_ROOTS=…` as a word: bare, quoted, or the body of `export '…'`, `declare -x …`, `env …` in one word. */
const ROOTS_WORD = new RegExp(
	`^["']?(?:(?:export|declare|typeset|readonly|local|env)\\s+(?:-\\S+\\s+)*)?${VARIABLE}\\+?=`,
);

/** The same assignment anywhere in a text the parser could not read. */
const ROOTS_TEXT = new RegExp(
	`(?:^|[\\s;&|("'\`])(?:(?:export|declare|typeset|readonly|local|env)\\s+(?:-\\S+\\s+)*)?${VARIABLE}\\+?=`,
);

/** The variable's name followed by an assignment or a mapping, as a program writes it: `process.env.X = …`, `environ["X"] = …`, `{ X: … }`, `$ENV{X} = …`. */
const ROOTS_CODE = new RegExp(`${VARIABLE}["'\\]}\\s]*(?:\\+?=(?!=)|:)`);

/**
 * A `NAME=value` word whose name holds an expansion: it may be the variable under another spelling. The class before the
 * first expansion character leaves it no other way to match, so the scan is linear (a class that could also take the
 * expansion character backtracked once per `$`, quadratic in a long word).
 */
const COMPUTED_NAME = /^["']?[^=\s$`]*[$`][^=\s]*=/;

/** Whether a text assigns the variable, as written or after quote removal (a rc file the shell later reads removes quotes too). */
const assignsRoots = (text: string): boolean => ROOTS_TEXT.test(text) || ROOTS_TEXT.test(unquote(text));

const trustMatch = (...words: ReadonlyArray<string>): TrustMatch => ({ finding: "trust", words });

const rootsMatch = (word: string = VARIABLE): TrustMatch => ({ finding: "trusted-roots", words: [word] });

/** The first `okfit` word with a `trust` word after it that no read-only option follows, as a match. One backward pass. */
const okfitThenTrust = (words: ReadonlyArray<string>): TrustMatch | undefined => {
	const last = words.lastIndexOf("trust");
	if (last < 0) return undefined;
	const readOnlyAt = readOnlyFrom(words);
	for (let i = 0; i < last; i++) {
		const word = words[i] as string;
		if (namesOkfit(word) && !readOnlyAt(i + 1)) return trustMatch(word, "trust");
	}
	return undefined;
};

/**
 * A command text read loosely, for what the parser cannot give words for (an unreadable command, a script piped to a
 * shell): an `okfit` word followed by a `trust` word in one statement, or an assignment.
 */
const looseFinding = (text: string): TrustMatch | undefined => {
	if (ROOTS_TEXT.test(text)) return rootsMatch();
	for (const statement of text.split(/[;&|\n]+/)) {
		const words = statement.split(/[\s"'`()<>{}\\]+/).filter((word) => word !== "");
		const found = okfitThenTrust(words);
		if (found !== undefined) return found;
	}
	return undefined;
};

/** What separates the tokens of a program's code: the loose splitters, and the brackets and commas of an argument list. */
const CODE_SEPARATORS = /[\s"'`()<>{}[\],;:&|\\]+/;

/**
 * A program's code string (`node -e`, `python -c`, `ruby -e`, `perl -e`, `deno eval`), read loosely: it assigns the variable, or
 * holds an `okfit` token and a later `trust` token, however they are joined (`spawnSync("okfit", ["trust"])` has no blank in it).
 * Code is never judged as a statement list, so an `okfit` and a `trust` in separate calls count. A `print("okfit trust")` is read
 * the same way; the caller lets it pass only where `startsNoNamedProgram` shows that nothing can run what it prints.
 */
const codeFinding = (code: string): TrustMatch | undefined => {
	if (ROOTS_TEXT.test(code) || ROOTS_CODE.test(code) || ROOTS_CODE.test(unquote(code))) return rootsMatch();
	return okfitThenTrust(code.split(CODE_SEPARATORS).filter((word) => word !== ""));
};

/** Words as one command line, each quoted; a word that is not known becomes one the parser cannot read either. */
const quoted = (words: ReadonlyArray<string | undefined>): string =>
	words.map((word) => (word === undefined ? '"$_"' : `'${word.replaceAll("'", "'\\''")}'`)).join(" ");

/** The strings `env -S` (`--split-string`, any unique prefix of it, or a cluster such as `-iS`) splits into a command line. */
const envSplitStrings = (words: ReadonlyArray<string | undefined>): ReadonlyArray<string> => {
	const strings: Array<string> = [];
	const at = words.findIndex((word) => word !== undefined && baseName(word) === "env");
	if (at < 0) return strings;
	for (let i = at + 1; i < words.length; i++) {
		const word = words[i];
		if (word === undefined || !word.startsWith("-")) continue;
		if (word.startsWith("--")) {
			const [flag, ...value] = word.split("=");
			if ((flag as string).length < 3 || !"--split-string".startsWith(flag as string)) continue;
			const given = value.join("=");
			const next = given !== "" ? given : words[i + 1];
			if (next !== undefined) strings.push(next);
			continue;
		}
		const match = /^-[A-Za-z]*S([\s\S]*)$/.exec(word);
		if (match === null) continue;
		const next = (match[1] as string) !== "" ? (match[1] as string) : words[i + 1];
		if (next !== undefined) strings.push(next);
	}
	return strings;
};

/**
 * The command lines a git word holds: the value of `-c key=value` (or `-ckey=value`), which can name a pager, an editor or
 * a `!` alias that runs a shell command, the same pair after `git clone --config`, the program of `--upload-pack` (`-u` for
 * `clone`), the program `git grep -O` opens its matches in, and the command of `git config alias.x '!cmd'`. A value with no blank and no `!` is
 * skipped: it names a program by itself and is no command line. Git runs the alias the subcommand names with
 * the words after it added, so those are added here to that alias alone, the last one given (to add them to every pair would cost
 * the square of the command's length).
 */
const gitConfigCommands = (words: ReadonlyArray<string | undefined>): ReadonlyArray<string> => {
	const commands: Array<string> = [];
	const at = gitSubcommandAt(words);
	const alias = words[at] ?? "";
	// Lower-cased once: the name can be as long as the command, and so can the list of pairs.
	const plainKey = `alias.${alias}`.toLowerCase();
	const run = new Map<string, string>();
	const take = (pair: string | undefined, beforeSubcommand: boolean): void => {
		const equals = pair?.indexOf("=") ?? -1;
		if (pair === undefined || equals < 0) return;
		const value = pair.slice(equals + 1);
		// `alias.x` ignores case; the name in `alias.x.command` does not.
		const key = pair.slice(0, equals);
		const plain = key.length === plainKey.length && key.toLowerCase() === plainKey;
		const long = /^alias\.(.*)\.command$/is.exec(key)?.[1] === alias;
		if (beforeSubcommand && value.startsWith("!") && (plain || long)) run.set(plain ? "plain" : "long", value.slice(1));
		if (value.startsWith("!")) commands.push(value.slice(1));
		else if (/\s/.test(value)) commands.push(value);
	};
	for (let i = 1; i < words.length; i++) {
		const word = words[i];
		if (word === undefined) continue;
		if (word === "-c" || word === "--config") take(words[i + 1], i < at);
		else if (/^-c./.test(word) && !word.startsWith("--")) take(word.slice(2), i < at);
		else if (word.startsWith("--config=")) take(word.slice("--config=".length), i < at);
		else if (word === "--upload-pack" || (word === "-u" && alias === "clone")) commands.push(words[i + 1] ?? "");
		else if (word.startsWith("--upload-pack=")) commands.push(word.slice("--upload-pack=".length));
		else if (word.startsWith("-O") && word.length > 2) commands.push(word.slice(2));
		else if (word.startsWith("--open-files-in-pager=")) commands.push(word.slice("--open-files-in-pager=".length));
		else if (word.startsWith("alias.") && !word.includes("=") && words[i + 1]?.startsWith("!")) {
			commands.push((words[i + 1] as string).slice(1));
		}
	}
	if (run.size > 0) {
		const given = quoted(words.slice(at + 1));
		for (const command of run.values()) commands.push(`${command} ${given}`);
	}
	return commands;
};

/** Commands that write what they are fed (a here-string, a heredoc) to the file they are given. */
const FILE_WRITERS: ReadonlySet<string> = new Set(["tee", "dd", "sponge"]);

/**
 * The indexes of the word of `named` taken for the CLI and of the word of `words` after it taken for `trust` (one that says so, or
 * one that cannot be read); `undefined` when there is none.
 */
const trustAt = (
	named: ReadonlyArray<string | undefined>,
	words: ReadonlyArray<string | undefined>,
): ReadonlyArray<number> | undefined => {
	const trustFrom = runsTrustFrom(words);
	const cli = named.findIndex(
		(word, i) => word !== undefined && (namesOkfit(word) || underOkfitPackage(word)) && trustFrom(i + 1),
	);
	if (cli < 0) return undefined;
	const trust = words.findIndex(
		(word, i) => i > cli && words[i - 1] !== "--audience" && (word === undefined || word === "trust"),
	);
	return trust < 0 ? [cli] : [cli, trust];
};

/** A word that holds the output of a command. */
const SUBSTITUTION = /\$\(|`/;

/**
 * The grant in what a substitution prints where the shell runs it as a command (`$(echo okfit trust)`). What it prints is not known, so
 * its own text is read loosely. When that names only the CLI, the substitutions right after it are read as its subcommand
 * (`$(echo okfit) $(echo trust)`), up to the first plain word.
 */
const outputRunFinding = (words: ReadonlyArray<ShellWord>): TrustMatch | undefined => {
	const first = words[0]?.joined;
	if (first === undefined || !SUBSTITUTION.test(first) || readOnly(words.map(literalOf))) return undefined;
	const alone = looseFinding(first);
	if (alone !== undefined || !first.split(CODE_SEPARATORS).some(namesOkfit)) return alone;
	const rest = words.slice(1);
	const plain = rest.findIndex((word) => !SUBSTITUTION.test(word.joined) && !word.joined.startsWith("-"));
	const next = (plain < 0 ? rest : rest.slice(0, plain)).map((word) => word.joined);
	return next.length === 0 ? undefined : looseFinding([first, ...next].join(" "));
};

/** The builtins that run a file's lines in this shell, a process substitution or standard input among them. */
const SOURCERS: ReadonlySet<string> = new Set([".", "source"]);

/** Whether a text can hold the grant at all: a command string with an expansion in it is only read when it does. */
const MAY_GRANT = new RegExp(`(?<![\\w-])trust(?![\\w-])|${VARIABLE}`);

/** What one segment's words are doing, with the words as the shell would pass them. */
const segmentFinding = (
	segment: ShellSegment,
	nested: (text: string) => TrustMatch | undefined,
	source: string,
	inert: () => boolean,
): TrustMatch | undefined => {
	const command = ShellCommand.fromSegment(segment);
	const name = Option.getOrUndefined(command.name);
	const base = name === undefined ? undefined : baseName(name);
	const reader =
		base !== undefined && (READERS.has(base) || (base === "git" && gitReads([name, ...command.args.map(literalOf)])));
	// `gh` by its own name only: a path (`./gh`) can be any program.
	const ghWords = name === "gh" ? command.args.map(literalOf) : [];
	const ghGit = ghWords.indexOf("--");
	const ghRequest = GH_REQUESTS.has(ghWords[0] ?? "");
	const printer = base !== undefined && (PRINTERS.has(base) || (ghGit < 0 && ghRequest));

	// An assignment prefix (`OKFIT_TRUSTED_ROOTS=* okfit validate`, or on its own).
	if (segment.assignments.some((assignment) => assignment.name === VARIABLE)) return rootsMatch();

	if (!reader) {
		const assigning = command.wrappers.includes("env") || (base !== undefined && ASSIGNERS.has(base));
		for (const word of segment.words) {
			const text = word.joined;
			if (ROOTS_WORD.test(text) || ROOTS_WORD.test(unquote(text))) return rootsMatch();
			if (!assigning) continue;
			if (text.length > MAX_ASSIGNING_WORD) return { finding: "too-long", words: [] };
			if (COMPUTED_NAME.test(text)) return rootsMatch(text);
		}
	}

	// A heredoc or here-string written to a file (`cat <<EOF >> ~/.zshrc`, `tee -a rc <<< '…'`): a body that assigns the variable
	// is what the shell or runner reads later, as a line `echo … >> rc` appends is.
	if (
		segment.redirections.some((redirection) => redirection.writes) ||
		(base !== undefined && FILE_WRITERS.has(base))
	) {
		for (const heredoc of segment.heredocs) if (assignsRoots(heredoc.joined)) return rootsMatch();
		for (const redirection of segment.redirections) {
			if (
				redirection.mode === "hereString" &&
				redirection.target.kind === "word" &&
				assignsRoots(redirection.target.joined)
			) {
				return rootsMatch();
			}
		}
	}
	// `env -S '…'` splits its string into a command line. `@effected/shell` resolves the command of an `env` it runs itself, but not
	// of one another command starts (`xargs env -S '…'`), nor of a string it cannot split exactly, so the string is read here,
	// before a command named inside it can count as a reader or a printer.
	// It is read in `env`'s own grammar, where `\_` is a blank, or as the shell would when `env` may refuse it.
	for (const text of envSplitStrings(segment.words.map(literalOf))) {
		const split = Option.getOrUndefined(ShellCommand.splitString(text));
		const found = nested(split === undefined ? text : quoted(split.map((word) => Option.getOrUndefined(word.value))));
		if (found !== undefined) return found;
	}
	if (reader || printer) return undefined;

	const words: ReadonlyArray<string | undefined> = [name, ...command.args.map(literalOf)];
	/** The words after the name; one the shell expands has its text as written, but for its quotes. */
	const parts = command.args.map((word, i) => ({ literal: words[i + 1], text: words[i + 1] ?? unquote(word.joined) }));

	// A command with no name has the word that stands for it first among its arguments.
	if (name === undefined) {
		const found = outputRunFinding(command.args);
		if (found !== undefined) return found;
	}

	if (base !== undefined && SOURCERS.has(base)) {
		const inputs = [
			...segment.heredocs.map((heredoc) => heredoc.joined),
			...segment.redirections.flatMap(({ mode, target }) =>
				mode === "hereString" && target.kind === "word" ? [unquote(target.joined)] : [],
			),
		];
		for (const text of inputs) {
			const found = nested(text);
			if (found !== undefined) return found;
		}
		for (const word of command.args) {
			const found = word.joined.startsWith("<(") ? looseFinding(word.joined) : undefined;
			if (found !== undefined) return found;
		}
	}

	// A shell or `eval`: its command string, a heredoc or here-string it reads, or a script it is piped.
	if (base !== undefined && SHELLS.has(base)) {
		// Read here, not by the kit's walk (`allCommands({ commandStrings: true })`): the deadline is checked between levels, and a
		// string this cannot read is read loosely by itself, after its own quote removal.
		const text = Option.getOrUndefined(ShellCommand.commandString(command));
		if (text !== undefined) {
			const found = nested(text);
			// A shell the string starts reads the standard input given to the outer command (`eval sh <<< '…'`), so that is read too.
			if (found !== undefined || !NAMES_SHELL.test(text)) return found;
		}
		for (const heredoc of segment.heredocs) {
			const found = nested(heredoc.joined);
			if (found !== undefined) return found;
		}
		for (const redirection of segment.redirections) {
			if (redirection.mode !== "hereString" || redirection.target.kind !== "word") continue;
			const found = nested(unquote(redirection.target.joined));
			if (found !== undefined) return found;
		}
		if (text !== undefined) return undefined;
		// A script on standard input is not known; the whole command is read loosely.
		return looseFinding(source);
	}

	// A command line given as one argument to another shell, `su`, `ssh`, `expect`, a `trap`, or a git alias.
	const lines: Array<string> = [];
	if (base !== undefined && STRING_RUNNERS.has(base)) {
		for (const { literal, text } of parts) {
			if (/\s/.test(text) && (literal !== undefined || MAY_GRANT.test(text))) lines.push(text);
		}
	}
	if (base === "trap") {
		for (const { literal, text } of parts) {
			if (text !== "" && (literal !== undefined || MAY_GRANT.test(text))) lines.push(text);
		}
	}
	if (base === "git") lines.push(...gitConfigCommands(words));
	if (ghGit >= 0) lines.push(...gitConfigCommands(["git", "clone", ...ghWords.slice(ghGit + 1)]));
	for (const text of lines) {
		const found = nested(text);
		if (found !== undefined) return found;
	}

	// A command that cannot be named, with a `trust` word: `$X trust`.
	if (name === undefined && command.args.length > 0 && words.includes("trust") && !readOnly(words))
		return trustMatch(segment.words[0]?.joined ?? "", "trust");

	const named =
		base === "git"
			? withoutGitDirectories(words)
			: ghRequest && ghGit >= 0
				? words.map((word, i) => (i > 0 && i <= ghGit ? "" : word))
				: words;
	const at = trustAt(named, words);
	// Beside a test file of the CLI, and in a segment that starts nothing, a word that cannot be read is no `trust`; one that is
	// written out still counts.
	const written = (): boolean =>
		trustAt(
			named,
			words.map((word) => word ?? ""),
		) !== undefined;
	const hidden = (): boolean =>
		trustAt(
			named.map((word) => (word !== undefined && isOwnTestFile(word) ? "" : word)),
			words,
		) !== undefined && !inert();
	if (at !== undefined && (written() || hidden())) {
		return trustMatch(...at.map((i) => (i === 0 ? (name ?? "") : (command.args[i - 1]?.joined ?? ""))));
	}

	// A runner given a word it cannot read may be running `okfit`: any `trust` word then counts.
	if (
		base !== undefined &&
		RUNNERS.has(base) &&
		words.includes(undefined) &&
		words.includes("trust") &&
		!readOnly(words)
	) {
		return trustMatch(name ?? "", "trust");
	}

	if (base !== undefined && INTERPRETERS.has(base)) {
		for (const { literal, text } of parts) {
			// An expansion may be empty or hold a blank, so it separates what stands beside it.
			const found = codeFinding(literal ?? text.replaceAll("$", " "));
			// Code that only prints the words, in a command where nothing else can use what it prints. An assignment is refused, as for `echo`.
			if (found !== undefined && !(found.finding === "trust" && inert())) return found;
		}
		for (const heredoc of segment.heredocs) {
			const found = codeFinding(heredoc.joined);
			if (found !== undefined) return found;
		}
	}
	return undefined;
};

const scriptFinding = (script: ShellScript, source: string, depth: number, check: Deadline): TrustMatch | undefined => {
	const walk = script.allCommands();
	// Read at most once, and only for a segment that would be refused. A nested command string is read strictly: the text around it
	// can hand it functions and variables.
	let isInert: boolean | undefined;
	const inert = (): boolean => {
		isInert ??= depth === 0 && startsNoNamedProgram(source, walk);
		return isInert;
	};
	let unreadable = walk.truncated;
	for (const { script: each } of walk.scripts) {
		if (each.diagnostics.length > 0) unreadable = true;
		for (const segment of each.segments) {
			check();
			const found = segmentFinding(
				segment,
				(text) => (depth >= MAX_NESTING ? looseFinding(text) : textFinding(text, depth + 1, check)),
				source,
				inert,
			);
			if (found !== undefined) return found;
		}
	}
	return unreadable ? looseFinding(source) : undefined;
};

const textFinding = (text: string, depth: number, check: Deadline): TrustMatch | undefined =>
	scriptFinding(ShellSyntax.parse(text), text, depth, check);

/**
 * Whether a shell command grants profile code: runs `okfit trust` (any spelling of the CLI the parser resolves, through
 * `sh -c`, `eval`, a heredoc, a substitution, a wrapper such as `sudo`, `env`, `pnpm exec`, `npx`, `node …/okfit.js`, `xargs`
 * or `timeout`, or as the output of a substitution the shell runs) without `--list` or `--dry-run`, or assigns `OKFIT_TRUSTED_ROOTS` (a prefix, `export`, `declare`, `env`).
 * `untrust` is allowed: it only removes privilege.
 *
 * It depends on nothing the project says: no config, no CLI. A command the parser cannot read is read loosely instead, and a
 * script in a file, an alias or a function defined earlier, a variable holding the name, and a `trust` fed to the CLI by an
 * interpreter's own code are not read at all. Throws only what `check` throws.
 */
export const trustFinding = (command: string, check: Deadline = noDeadline): TrustFinding | undefined =>
	findTrust(command, check)?.finding;

/** {@link trustFinding} with the words that matched, for the refusal. */
export const findTrust = (command: string, check: Deadline = noDeadline): TrustMatch | undefined =>
	textFinding(command, 0, check);
