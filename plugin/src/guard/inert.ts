import type { ShellCommandWalk } from "@effected/shell";

/**
 * Whether a whole command is so plain that it starts no program its words name, so that a path called `okfit` in it is not the CLI.
 *
 * The text is matched against a small grammar of its own, and everything outside it keeps the strict reading: commands of plain
 * words, joined by a newline, `;`, `&&` or `||`. Bash, zsh and `@effected/shell` read such a text the same way. They do not
 * agree on braces, parentheses and reserved words (zsh ends a group at any bare `}`, and `a b () …` defines two functions there),
 * so none of those can appear outside quotes. A wrong "it runs nothing" opens the grant check, while a missing form only keeps a
 * false refusal: widen this only with a proof for both shells.
 */

/**
 * One word: characters no shell gives a meaning, `'…'`, and `"…"` with nothing in it but text, `$name` and `${name}`. Printable
 * ASCII only; between double quotes all of it but `!`, `"`, `$`, `\` and the backtick. A `[` or `:` after a variable is a subscript or a modifier in zsh.
 */
const WORD =
	/(?:~(?=\/))?(?:[A-Za-z0-9_./@+,-]|'[ -&(-~]*'|"(?:[A-Za-z0-9 #%&'()*+,./:;<=>?@[\]^_{|}~-]|\$(?:[A-Za-z_][A-Za-z0-9_]*(?![A-Za-z0-9_])|\{[A-Za-z_][A-Za-z0-9_]*\})(?![[:]))*")+/y;

const BLANKS = /[ \t]+/y;

/** What joins two commands. No `&` or `|`, where one runs beside another. */
const JOINER = /[ \t]*(?:;|&&|\|\||\n)[ \t\n]*/y;

/** The longest text read: a real one is short, and the bound keeps the matching cheap. */
const MAX_TEXT = 4096;

/** Builtins that start nothing, so no file on `PATH` can take their place. */
const BUILTINS: ReadonlySet<string> = new Set(["cd", "echo"]);

/** Programs with no option that starts another one, and that put no file anywhere. */
const TOOLS: ReadonlySet<string> = new Set(["mkdir", "rm"]);

/** Programs that start nothing either, but put files where the caller says: the CLI may then answer to another command's name. */
const COPIERS: ReadonlySet<string> = new Set(["cp", "mv"]);

/** The CLI's own file rather than a directory of that name: copied, it runs under a name the check does not know. */
const CLI_FILE = /(?:^|\/)(?:\.?bin|node_modules|dist)\/|\.(?:[cm]?[jt]s|cmd|exe|ps1|bat)$/i;

/** The commands of a text as lists of words, as written; `undefined` when any of it is outside the grammar. */
const flatCommands = (source: string): ReadonlyArray<ReadonlyArray<string>> | undefined => {
	const text = source.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
	let at = 0;
	const take = (pattern: RegExp): string | undefined => {
		pattern.lastIndex = at;
		const found = pattern.exec(text)?.[0];
		at += found?.length ?? 0;
		return found;
	};
	const commands: Array<Array<string>> = [[]];
	while (true) {
		const word = take(WORD);
		if (word === undefined) return undefined;
		commands.at(-1)?.push(word);
		if (at === text.length) return commands;
		if (take(JOINER) !== undefined) commands.push([]);
		else if (take(BLANKS) === undefined) return undefined;
	}
};

/** Whether the parser read the same words and no more: one script, no function, comment, assignment, redirection or doubt. */
const parsedAlike = (walk: ShellCommandWalk, commands: ReadonlyArray<ReadonlyArray<string>>): boolean => {
	const script = walk.scripts[0]?.script;
	return (
		script !== undefined &&
		walk.scripts.length === 1 &&
		!walk.truncated &&
		script.diagnostics.length + script.functions.length + script.comments.length === 0 &&
		script.segments.length === commands.length &&
		script.segments.every(
			({ words, assignments, redirections }, i) =>
				assignments.length + redirections.length === 0 &&
				words.length === commands[i]?.length &&
				words.every((word, j) => word.joined === commands[i]?.[j]),
		)
	);
};

export const startsNoNamedProgram = (source: string, walk: ShellCommandWalk): boolean => {
	if (source.length > MAX_TEXT) return false;
	const commands = flatCommands(source);
	if (commands === undefined || !parsedAlike(walk, commands)) return false;
	let copied = false;
	for (const [name = "", ...args] of commands) {
		if (BUILTINS.has(name)) {
			if (name === "cd" && args.length > 1) return false;
			continue;
		}
		// Once a file is put somewhere, any program that starts later may be the CLI under that program's name.
		if (copied) return false;
		if (TOOLS.has(name)) continue;
		if (!COPIERS.has(name) || args.some((word) => CLI_FILE.test(word.replace(/['"]/g, "")))) return false;
		copied = true;
	}
	return true;
};
