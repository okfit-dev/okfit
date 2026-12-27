import type { ShellCommandWalk, ShellSegment, ShellWord } from "@effected/shell";
import { ShellCommand } from "@effected/shell";
import { Option } from "effect";

/**
 * Which segments of a command cannot start a program their words name, so that a path or a repository called `okfit` in one is
 * not the CLI. Everything here is a list of what is allowed: a form that is on no list keeps the strict reading, because a wrong
 * "it runs nothing" opens the grant check while a missing form only keeps a false refusal.
 *
 * A segment is never judged alone. `cp /w/okfit "$HOME/bin/ls"; ls "$x"` starts the CLI by its second command, so the excuse is
 * given only when every command of the whole text is on a list, and nothing in it is evaluated, redefined or written to a file.
 */

/** Builtins of bash and zsh that start nothing: no file on `PATH` can take their place. */
const BUILTINS: ReadonlySet<string> = new Set(["cd", "echo", "pwd", "true", "false", ":"]);

/**
 * Programs with no option that starts another one, and that put no file under a name of the caller's choice. `grep` and `cat` are
 * left out: hosts and users put `ugrep` (`--filter=…`) and `bat` (`--pager=…`), which run a command, behind those names.
 */
const TOOLS: ReadonlySet<string> = new Set([
	"basename",
	"dirname",
	"head",
	"ls",
	"mkdir",
	"mktemp",
	"rm",
	"tail",
	"wc",
]);

/** Programs that start nothing either, but put files where the caller says: the CLI may then answer to another command's name. */
const COPIERS: ReadonlySet<string> = new Set(["cp", "mv"]);

/** The commands of the lists above whose words may name `okfit` beside a word that cannot be read. */
const EXCUSED: ReadonlySet<string> = new Set(["cp", "mv", "mkdir", "rm"]);

/** Words that run a list of commands more than once. The others zsh and bash have (`repeat`, `select`) are on no list. */
const LOOPS: ReadonlySet<string> = new Set(["for", "while", "until"]);

/** The words that may stand before a command, or alone: what they do to it is judged here. `coproc`, `function` and `select` are not. */
const KEYWORDS: ReadonlySet<string> = new Set([
	"if",
	"then",
	"elif",
	"else",
	"fi",
	"while",
	"until",
	"do",
	"done",
	"!",
	"{",
	"}",
]);

/** The name of a variable a script may set: lower case, since the shells' and programs' own are upper case but for these. */
const PLAIN_NAME = /^[a-z][a-z0-9_]*$/;

/** Lower-case names zsh gives a meaning (`path` is `PATH`) and the ones npm reads its config from. */
const SPECIAL_NAME =
	/^(?:npm_|zsh_|dis_)|path$|functions$|aliases$|^(?:argv|status|pipestatus|prompt|psvar|histchars|fignore|signals|watch|commands|builtins|options|parameters|modules|mapfile|history|dirstack|nameddirs|userdirs|widgets|keymaps|sysparams)$/;

const settable = (name: string): boolean => PLAIN_NAME.test(name) && !SPECIAL_NAME.test(name);

/** `$name`, `${name}`, or a positional or special parameter: read and nothing else (`${x@P}` and zsh's `${(e)x}` evaluate). */
const PLAIN_VARIABLE = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}|[0-9@*#?])$/;

/** Whether every expansion of a word only reads a variable or runs a substitution, which is a script of the walk itself. */
const plainWord = (word: ShellWord): boolean => {
	let variables = false;
	for (const part of word.parts) {
		switch (part.kind) {
			case "singleQuoted":
			case "ansiC":
			case "commandSubstitution":
				break;
			// A `$` left in the text is an expansion of zsh the parser does not know (`$~x` globs, and a glob can run code there).
			case "bare":
				if (part.raw.includes("$")) return false;
				break;
			case "tilde":
				if (part.raw !== "~") return false;
				break;
			case "glob":
				if (part.raw !== "*" && part.raw !== "?") return false;
				break;
			case "variable":
				if (!PLAIN_VARIABLE.test(part.raw)) return false;
				variables = true;
				break;
			case "doubleQuoted":
				if (part.localized) return false;
				for (const piece of part.pieces) {
					if (typeof piece === "string") {
						if (piece.includes("$")) return false;
					} else if (piece.kind === "variable") {
						if (!PLAIN_VARIABLE.test(piece.raw)) return false;
						variables = true;
					} else if (piece.kind !== "commandSubstitution") return false;
				}
				break;
			default:
				return false;
		}
	}
	// zsh reads `$x[…]` as a subscript, and evaluates it.
	return !(variables && word.joined.includes("["));
};

const substitutes = (word: ShellWord): boolean =>
	word.parts.some(
		(part) =>
			part.kind === "commandSubstitution" ||
			(part.kind === "doubleQuoted" && part.expansions.some((each) => each.kind === "commandSubstitution")),
	);

const literalOf = (word: ShellWord | undefined): string | undefined =>
	word === undefined ? undefined : Option.getOrUndefined(word.literal);

/** A repository by its `https` address: no other transport, no user name, no query. */
const HTTPS_REPOSITORY = /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?\/[A-Za-z0-9_./~-]+$/;

const CLONE_FLAGS: ReadonlySet<string> = new Set([
	"-q",
	"--quiet",
	"-v",
	"--verbose",
	"--progress",
	"--bare",
	"-n",
	"--no-checkout",
	"--single-branch",
	"--no-single-branch",
	"--no-tags",
]);
const CLONE_VALUES: ReadonlySet<string> = new Set(["--depth", "-b", "--branch", "-o", "--origin"]);
const CLONE_VALUE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

/** How a word starts when it can be no option: with a character that is not a dash, known from the text. */
const NO_OPTION = /^[A-Za-z0-9_./]/;

/** Whether a word starts with a character that is known from the text and is no dash. */
const startsPlainly = (word: ShellWord): boolean => {
	const literal = literalOf(word);
	if (literal !== undefined) return NO_OPTION.test(literal);
	const [first] = word.parts;
	if (first?.kind === "tilde") return true;
	if (first?.kind === "bare") return NO_OPTION.test(first.raw);
	if (first?.kind !== "doubleQuoted") return false;
	const [piece] = first.pieces;
	return typeof piece === "string" && NO_OPTION.test(piece);
};

/** Whether a word is one argument: an expansion outside quotes can become several, any of them an option. */
const isOneArgument = (word: ShellWord): boolean =>
	word.parts.every(({ kind }) => kind !== "variable" && kind !== "commandSubstitution" && kind !== "glob");

/** The variable a word is, when it is `"$name"` and nothing else (`"$a$b"` starts with `b` when `a` is empty). */
const variableOf = (word: ShellWord): string | undefined => {
	const [part] = word.parts;
	if (word.parts.length !== 1 || part?.kind !== "doubleQuoted" || part.pieces.length !== 1) return undefined;
	const [piece] = part.pieces;
	const name = typeof piece === "object" && piece.kind === "variable" ? piece.raw.replace(/[${}]/g, "") : "";
	// Not `$_`, `$1` or `$@`: the words of the command before, or of the caller.
	return /^[A-Za-z]/.test(name) ? name : undefined;
};

/**
 * Whether a word is one argument that is no option. `git` and `npm` take options after their operands too, so a word that cannot
 * be read could be `--config=core.sshCommand=…`. `"$name"` passes unless the text itself gives `name` a value that may be an option
 * (`suspects`); what an earlier command left in the environment is not known here.
 */
const isOperand = (word: ShellWord, suspects: ReadonlySet<string>): boolean => {
	const name = variableOf(word);
	return name === undefined ? isOneArgument(word) && startsPlainly(word) : !suspects.has(name);
};

/**
 * Whether the words after `git` are a clone of an `https` repository with nothing that can name a program: not `-c`/`--config`,
 * `-u`/`--upload-pack`, `--template` (its hooks run), `--recurse-submodules`, an `ext::` address, nor a word that may be one.
 */
const plainClone = (args: ReadonlyArray<ShellWord>, suspects: ReadonlySet<string>): boolean => {
	if (literalOf(args[0]) !== "clone") return false;
	const operands: Array<ShellWord> = [];
	for (let i = 1; i < args.length; i++) {
		const word = args[i] as ShellWord;
		const literal = literalOf(word);
		if (literal === "--") {
			operands.push(...args.slice(i + 1));
			break;
		}
		if (literal?.startsWith("-") === true) {
			if (CLONE_FLAGS.has(literal)) continue;
			const equals = literal.indexOf("=");
			const value = equals < 0 ? literalOf(args[++i]) : literal.slice(equals + 1);
			if (!CLONE_VALUES.has(equals < 0 ? literal : literal.slice(0, equals)) || !CLONE_VALUE.test(value ?? ""))
				return false;
			continue;
		}
		if (operands.length === 2 || !isOperand(word, suspects)) return false;
		operands.push(word);
	}
	return operands.length <= 2 && HTTPS_REPOSITORY.test(literalOf(operands[0]) ?? "");
};

/** A package by its name in the registry, with a plain version or tag: no address, path or file, which npm fetches by running git or a script. */
const REGISTRY_PACKAGE = /^(?:okfit|@okfit\/(?:cli|plugin))(?:@(?:[0-9]+(?:\.[0-9]+){0,2}|[a-z]+))?$/;

/**
 * Whether the words after `npm` view a package of the registry. Fields follow, and no option but
 * `--json`: npm 6 loads the file of `--onload-script` and starts the program of `--browser` for `--usage`, whatever the command.
 */
const registryView = (args: ReadonlyArray<ShellWord>, suspects: ReadonlySet<string>): boolean =>
	literalOf(args[0]) === "view" &&
	REGISTRY_PACKAGE.test(literalOf(args[1]) ?? "") &&
	args.slice(2).every((word) => literalOf(word) === "--json" || isOperand(word, suspects));

/** The one spelling of a loop whose words are only values: `for name in …`. */
const plainFor = (segment: ShellSegment, command: ShellCommand): boolean =>
	segment.words[segment.words.length - command.args.length - 1]?.joined === "for" &&
	settable(command.args[0]?.joined ?? "") &&
	command.args[1]?.joined === "in";

/**
 * The CLI's own file rather than a directory of that name: copied, it runs under a name the check does not know. Read only for
 * `cp` and `mv`.
 */
const CLI_FILE = /(?:^|\/)(?:\.?bin|node_modules|dist)\/|\.(?:[cm]?[jt]s|cmd|exe|ps1|bat)$/i;

const never = (): boolean => false;

/**
 * Reads a whole command and answers which of its segments start no program their words name. The answer is no for every segment
 * unless each command of the text, substitutions included, is known to start none.
 */
export const inertSegments = (walk: ShellCommandWalk): ((segment: ShellSegment) => boolean) => {
	const top = walk.scripts[0]?.script;
	if (walk.truncated || top === undefined) return never;

	const suspects = new Set<string>();
	const commands = new Map<ShellSegment, ShellCommand>();
	for (const { script } of walk.scripts) {
		// An interactive zsh runs what looks like a comment, so a text with one is left alone.
		if (script.diagnostics.length > 0 || script.functions.length > 0 || script.comments.length > 0) return never;
		for (const segment of script.segments) {
			const command = ShellCommand.fromSegment(segment);
			if (segment.role !== "command" || command.wrappers.length > 0 || command.evaluated.length > 0) return never;
			// `x=1 cp …` hands the variable to the program; only a line of assignments is read.
			if (segment.assignments.length > 0 && segment.words.length > 0) return never;
			for (const { name, value } of segment.assignments) {
				if (!settable(name) || !plainWord(value)) return never;
				if (!startsPlainly(value)) suspects.add(name);
			}
			if (!segment.words.every(plainWord)) return never;
			if (
				plainFor(segment, command) &&
				!command.args.slice(2).every((word) => isOneArgument(word) && startsPlainly(word))
			)
				suspects.add((command.args[0] as ShellWord).joined);
			for (const { mode, target, variable } of segment.redirections) {
				const to = target.kind === "word" ? literalOf(target) : undefined;
				const discards = (mode === "output" || mode === "append") && to === "/dev/null";
				if (Option.isSome(variable) || !(discards || (mode === "duplicate" && to !== undefined))) return never;
			}
			commands.set(segment, command);
		}
	}

	const excused = new Set<ShellSegment>();
	let copier: ShellSegment | undefined;
	let loops = false;
	let background = false;
	for (const [segment, command] of commands) {
		background ||= segment.background;
		loops ||= segment.words.some((word) => LOOPS.has(word.joined));
		const name = Option.getOrUndefined(command.name);
		if (name === undefined) {
			// Nothing but `do`, `fi`, `}` and the like: a lone `"$x"` has no name either, and runs.
			if (!segment.words.every((word) => KEYWORDS.has(word.joined))) return never;
			continue;
		}
		if (!segment.words.slice(0, -command.args.length - 1).every((word) => KEYWORDS.has(word.joined))) return never;
		// One copy at most (see below), so a second is not read.
		if (copier !== undefined && (COPIERS.has(name) || name === "git")) return never;
		const copies = COPIERS.has(name) || (name === "git" && plainClone(command.args, suspects));
		if (
			!copies &&
			!BUILTINS.has(name) &&
			!TOOLS.has(name) &&
			!(name === "npm" && registryView(command.args, suspects)) &&
			!(name === "for" && plainFor(segment, command))
		)
			return never;
		if (copies) copier = segment;
		if (COPIERS.has(name) && command.args.some((word) => CLI_FILE.test(literalOf(word) ?? ""))) continue;
		if (EXCUSED.has(name) || name === "git" || name === "npm" || name === "for") excused.add(segment);
	}

	// Once a file is put somewhere, any program that starts later may be the CLI under that program's name. So the one that puts it
	// is the last one to start: at the top level, with no loop, pipe or `&`, and only builtins without a substitution after it.
	if (copier !== undefined) {
		if (loops || background) return never;
		const last = top.segments.findLastIndex((segment) => {
			const name = commands.get(segment)?.name;
			return name !== undefined && Option.isSome(name) && !BUILTINS.has(name.value);
		});
		if (top.segments[last] !== copier || top.segments.some((segment) => segment.inPipeline)) return never;
		const after = top.segments.slice(last + 1);
		if (after.some(({ words, assignments }) => [...words, ...assignments.map(({ value }) => value)].some(substitutes)))
			return never;
	}
	return (segment) => excused.has(segment);
};
