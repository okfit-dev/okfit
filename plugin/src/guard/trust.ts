import type { ShellScript, ShellSegment, ShellWord } from "@effected/shell";
import { ShellCommand, ShellSyntax } from "@effected/shell";
import { Option } from "effect";
import type { Deadline } from "./deadline.js";
import { noDeadline } from "./deadline.js";

/**
 * What the profile-code grant guard refuses: an agent granting profile code, which only the user may do.
 *
 * - `trust`: a shell command that runs `okfit trust`, in any spelling the parser resolves, without `--list` or `--dry-run`.
 * - `trusted-roots`: a shell command that assigns `OKFIT_TRUSTED_ROOTS`, the variable that grants profile code to every
 *   okfit run it reaches.
 * - `too-long`: an assignment with a word too long to read, which the guard refuses instead of skipping.
 */
export type TrustFinding = "trust" | "trusted-roots" | "too-long";

/**
 * The longest word of an assigning segment (`export`, `declare`, `env`, …) the guard judges. A longer one is refused: no
 * real assignment needs it, and a word that long can hide the variable's name behind work the guard cannot afford.
 */
export const MAX_ASSIGNING_WORD = 8192;

const VARIABLE = "OKFIT_TRUSTED_ROOTS";

const HAND_OVER =
	"Give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.";

const TOO_LONG_REASON = [
	"okfit: refusing to run this command unchecked.",
	"A word of an assignment in it is too long for the profile-code grant check to read, and only the user grants profile code.",
	"Split it into smaller commands, or give the user the command in a bash code block (one complete command per line) and let them run it in their own terminal.",
].join("\n");

/**
 * The refusal text for a finding: three lines joined by a newline, no trailing newline. It says the user grants profile
 * code and tells the agent to hand over the command in a bash code block.
 */
export const trustDenyReason = (finding: TrustFinding): string =>
	finding === "too-long"
		? TOO_LONG_REASON
		: finding === "trust"
			? [
					"okfit: refusing to run `okfit trust`.",
					"Profile code runs with the user's permissions, so only the user grants it: an agent must not grant it, on its own or when asked to.",
					`${HAND_OVER} \`okfit trust --list\` and \`okfit trust --dry-run\` are allowed.`,
				].join("\n")
			: [
					`okfit: refusing to set ${VARIABLE}.`,
					"It grants profile code to every okfit run it reaches, with no review, so only the user sets it: an agent must not grant profile code, on its own or when asked to.",
					HAND_OVER,
				].join("\n");

/** How many nested command strings (`bash -c`, `eval`, a heredoc fed to a shell) are followed. */
const MAX_NESTING = 8;

/** The shells and `eval`, whose command string is parsed in turn. */
const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ksh", "eval"]);

/** Commands that only read or print their arguments, so a word of theirs naming okfit runs nothing. */
const READERS: ReadonlySet<string> = new Set([
	"grep",
	"egrep",
	"fgrep",
	"rg",
	"ag",
	"cat",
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

const stripExtension = (name: string): string => name.replace(/\.[cm]?[jt]s$/, "");

/**
 * Whether a word names the okfit CLI: `okfit` (with a version, by any path), its published packages (`@okfit/cli`,
 * `@okfit/plugin`), or the entry file of one of them (`bin.ts`, `okfit.js`).
 */
const namesOkfit = (word: string): boolean => {
	if (/^(?:okfit|@okfit\/(?:cli|plugin))(?:@[^/\s]+)?$/.test(word)) return true;
	const base = stripExtension(baseName(word));
	if (base === "okfit") return true;
	return base === "bin" && /(?:^|\/)(?:@okfit\/(?:cli|plugin)|packages\/(?:cli|plugin))\//.test(word);
};

/** The options that make `okfit trust` read-only. The negated and `=`-valued spellings never count. */
const readOnly = (words: ReadonlyArray<string | undefined>): boolean =>
	words.some((word) => word === "--list" || word === "--dry-run") &&
	!words.some((word) => word !== undefined && /^--(?:no-)?(?:list|dry-run)=|^--no-(?:list|dry-run)$/.test(word));

/**
 * Whether the words after an `okfit` word run `trust`: the first operand is `trust`, or is a word that cannot be read, or is
 * not one of the other subcommands (then a later `trust` still counts: it may be a flag's value, as in `--config x trust`).
 */
const runsTrust = (rest: ReadonlyArray<string | undefined>): boolean => {
	if (readOnly(rest)) return false;
	let endOfOptions = false;
	for (let i = 0; i < rest.length; i++) {
		const word = rest[i];
		if (word === undefined) return true;
		if (!endOfOptions && word === "--") {
			endOfOptions = true;
			continue;
		}
		if (!endOfOptions && word.startsWith("-")) {
			if (word === "--audience") i++;
			continue;
		}
		if (word === "trust") return true;
		if (OTHER_SUBCOMMANDS.has(word)) return false;
	}
	return false;
};

/** The literal text of a word, or `undefined` when the shell would expand it. */
const literalOf = (word: ShellWord): string | undefined => Option.getOrUndefined(word.literal);

/** `OKFIT_TRUSTED_ROOTS=…` as a word: bare, quoted, or the body of `export '…'`, `declare -x …`, `env …` in one word. */
const ROOTS_WORD = new RegExp(
	`^["']?(?:(?:export|declare|typeset|readonly|local|env)\\s+(?:-\\S+\\s+)*)?${VARIABLE}\\+?=`,
);

/** The same assignment anywhere in a text the parser could not read. */
const ROOTS_TEXT = new RegExp(
	`(?:^|[\\s;&|("'\`])(?:(?:export|declare|typeset|readonly|local|env)\\s+(?:-\\S+\\s+)*)?${VARIABLE}\\+?=`,
);

/**
 * A `NAME=value` word whose name holds an expansion: it may be the variable under another spelling. The class before the
 * first expansion character leaves it no other way to match, so the scan is linear (a class that could also take the
 * expansion character backtracked once per `$`, quadratic in a long word).
 */
const COMPUTED_NAME = /^["']?[^=\s$`]*[$`][^=\s]*=/;

/**
 * A command text read loosely, for what the parser cannot give words for (an unreadable command, a script piped to a
 * shell, a program's code string): an `okfit` word followed by a `trust` word in one statement, or an assignment.
 */
const looseFinding = (text: string): TrustFinding | undefined => {
	if (ROOTS_TEXT.test(text)) return "trusted-roots";
	for (const statement of text.split(/[;&|\n]+/)) {
		const words = statement.split(/[\s"'`()<>{}\\]+/).filter((word) => word !== "");
		for (let i = 0; i < words.length; i++) {
			if (!namesOkfit(words[i] as string)) continue;
			if (words.slice(i + 1).includes("trust") && !readOnly(words.slice(i + 1))) return "trust";
		}
	}
	return undefined;
};

/** What one segment's words are doing, with the words as the shell would pass them. */
const segmentFinding = (
	segment: ShellSegment,
	nested: (text: string) => TrustFinding | undefined,
	source: string,
): TrustFinding | undefined => {
	const command = ShellCommand.fromSegment(segment);
	const name = Option.getOrUndefined(command.name);
	const base = name === undefined ? undefined : baseName(name);
	const reader = base !== undefined && READERS.has(base);
	const printer = base !== undefined && PRINTERS.has(base);

	// An assignment prefix (`OKFIT_TRUSTED_ROOTS=* okfit validate`, or on its own).
	if (segment.assignments.some((assignment) => assignment.name === VARIABLE)) return "trusted-roots";

	if (!reader) {
		const assigning = command.wrappers.includes("env") || (base !== undefined && ASSIGNERS.has(base));
		for (const word of segment.words) {
			const text = word.joined;
			if (ROOTS_WORD.test(text)) return "trusted-roots";
			if (!assigning) continue;
			if (text.length > MAX_ASSIGNING_WORD) return "too-long";
			if (COMPUTED_NAME.test(text)) return "trusted-roots";
		}
	}
	if (reader || printer) return undefined;

	const words: ReadonlyArray<string | undefined> = [name, ...command.args.map(literalOf)];

	// A shell or `eval`: its command string, a heredoc or here-string it reads, or a script it is piped.
	if (base !== undefined && SHELLS.has(base)) {
		const text = Option.getOrUndefined(ShellCommand.commandString(command));
		if (text !== undefined) return nested(text);
		for (const heredoc of segment.heredocs) {
			const found = nested(heredoc.joined);
			if (found !== undefined) return found;
		}
		for (const redirection of segment.redirections) {
			if (redirection.mode !== "hereString" || redirection.target.kind !== "word") continue;
			const found = nested(redirection.target.joined);
			if (found !== undefined) return found;
		}
		// A script on standard input is not known; the whole command is read loosely.
		return looseFinding(source);
	}

	// A command that cannot be named, with a `trust` word: `$X trust`.
	if (name === undefined && command.args.length > 0 && words.includes("trust") && !readOnly(words)) return "trust";

	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		if (word !== undefined && namesOkfit(word) && runsTrust(words.slice(i + 1))) return "trust";
	}

	// A runner given a word it cannot read may be running `okfit`: any `trust` word then counts.
	if (
		base !== undefined &&
		RUNNERS.has(base) &&
		words.includes(undefined) &&
		words.includes("trust") &&
		!readOnly(words)
	) {
		return "trust";
	}

	if (base !== undefined && INTERPRETERS.has(base)) {
		for (const word of words.slice(1)) {
			const found = word?.includes(" ") ? looseFinding(word) : undefined;
			if (found !== undefined) return found;
		}
		for (const heredoc of segment.heredocs) {
			const found = looseFinding(heredoc.joined);
			if (found !== undefined) return found;
		}
	}
	return undefined;
};

const scriptFinding = (
	script: ShellScript,
	source: string,
	depth: number,
	check: Deadline,
): TrustFinding | undefined => {
	const walk = script.allCommands();
	let unreadable = walk.truncated;
	for (const { script: each } of walk.scripts) {
		if (each.diagnostics.length > 0) unreadable = true;
		for (const segment of each.segments) {
			check();
			const found = segmentFinding(
				segment,
				(text) => (depth >= MAX_NESTING ? looseFinding(text) : textFinding(text, depth + 1, check)),
				source,
			);
			if (found !== undefined) return found;
		}
	}
	return unreadable ? looseFinding(source) : undefined;
};

const textFinding = (text: string, depth: number, check: Deadline): TrustFinding | undefined =>
	scriptFinding(ShellSyntax.parse(text), text, depth, check);

/**
 * Whether a shell command grants profile code: runs `okfit trust` (any spelling of the CLI the parser resolves, through
 * `sh -c`, `eval`, a heredoc, a substitution, a wrapper such as `sudo`, `env`, `pnpm exec`, `npx`, `node …/okfit.js`, `xargs`
 * or `timeout`) without `--list` or `--dry-run`, or assigns `OKFIT_TRUSTED_ROOTS` (a prefix, `export`, `declare`, `env`).
 * `untrust` is allowed: it only removes privilege.
 *
 * It depends on nothing the project says: no config, no CLI. A command the parser cannot read is read loosely instead, and a
 * script in a file, an alias or a function defined earlier, a variable holding the name, and a `trust` fed to the CLI by an
 * interpreter's own code are not read at all. Throws only what `check` throws.
 */
export const trustFinding = (command: string, check: Deadline = noDeadline): TrustFinding | undefined =>
	textFinding(command, 0, check);
