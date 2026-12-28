import { GitRemote } from "@effected/git";
import { ErrorText } from "@effected/kit";
import { SchemaIssue } from "effect";
import { describeIssue } from "./config/issues.js";
import { untrustedLine } from "./render/plainLine.js";

/**
 * An error's text for a person, with what git or a signing program printed on it when the error holds that output.
 *
 * @remarks
 * The kit's git errors (`GitCommandError`, `SigningFailedError`) keep git's `stderr` and `detail` off `message`, so
 * every log line and span exporter that renders a message stays free of it, and offer `messageWithOutput()` for the
 * caller that chose to put the output in its own text. okfit's outcome and error messages are diagnostic text that
 * may hold that output (they are scrubbed of credentials, checkout paths and the git directory before a caller
 * reads them), so a message okfit builds from a kit git error reads this and not `message`. Any other error reads as `ErrorText.describe` reads it (its `message`), so a union
 * holding both kinds needs no `instanceof` to be read. The kit's `ErrorText.withOutput`.
 *
 * @internal
 */
export const failureText = (error: { readonly message: string }): string => ErrorText.withOutput(error);

/**
 * What follows the message of an error a schema's constructor threw: the message says only that validation failed, and
 * its cause is the issue that names the key and the values it takes. One cleaned, bounded line that starts with `: `, and
 * empty for any other error.
 *
 * @internal
 */
export const schemaIssueText = ({ cause }: Error): string =>
	SchemaIssue.isIssue(cause) ? `: ${untrustedLine(describeIssue(cause))}` : "";

/**
 * What {@link scrubText} takes out of a text: a path for the label that stands in its place, and a token's exact value.
 *
 * @internal
 */
export interface ScrubOptions {
	/** Paths and the label that replaces each, in the order given: name the more specific path first. */
	readonly paths?: ReadonlyArray<readonly [path: string, label: string]>;
	/** A token's value, replaced by `<token>` wherever it appears. */
	readonly token?: string;
}

/**
 * Whether `path` names a place a text can be scrubbed by: not empty, not only separators and dots (`/`, `.`, `..`,
 * `//`) and not so short that replacing it would eat unrelated text, as a work tree of `/` would eat every slash.
 */
const scrubbablePath = (path: string): boolean => path.length >= 4 && !/^[\\/.]*$/.test(path);

/** A `.git` path component, by its separator before it and what may follow it: a separator, a delimiter or the end. */
const GIT_ANCHOR = /(?<=[\\/])\.git(?=[\\/\s'"`:,;)]|\.(?:[\s'"`]|$)|$)/g;

/** What follows a `.git` component of a path: more components, up to a quote, a space or git's own punctuation. */
const GIT_SUFFIX = /[\\/][^\s'"`,;]*?(?=[:.)]*(?:[\s'"`,;]|$))/y;

/** What ends the text of a path before it: a quote, a list or assignment mark, a line end or git's `: `. */
const PATH_START_BREAK = /['"`,;(=\r\n]|:\s/g;

/** Where an absolute path begins in a run of text: a root slash, a drive letter or a UNC prefix after a space or the start. */
const ABSOLUTE_START = /(?<![^\s])(?:[A-Za-z]:[\\/]|\\\\|\/)/;

/**
 * Every path through a `.git` directory (a repository's or a submodule's) as `<git-dir>`, whatever its separators.
 * Git quotes some paths and prints others bare, so the start of one is found by reading back from the `.git`
 * component: to the nearest quote, comma, `=` or git's `: ` (a path with a space in it stays whole), and within that
 * run to its first absolute path (a slash root, a drive letter or a UNC prefix; a relative path starts at its own
 * word). An unquoted path with a space cannot be told from prose that names another path first, so the scrub takes
 * from the first absolute path of the run: it over-scrubs and never leaks. A space after the `.git` component ends
 * the path there. `.github`, `.gitignore`, `.gitmodules` and `repo.git` are no `.git` component.
 */
const scrubGitDirs = (text: string): string => {
	let out = "";
	let cursor = 0;
	for (const match of text.matchAll(GIT_ANCHOR)) {
		const anchor = match.index;
		if (anchor < cursor) continue;
		const before = text.slice(cursor, anchor);
		let runStart = 0;
		for (const stop of before.matchAll(PATH_START_BREAK)) runStart = stop.index + stop[0].length;
		const run = before.slice(runStart);
		const absolute = ABSOLUTE_START.exec(run);
		const start =
			cursor +
			runStart +
			(absolute !== null ? absolute.index : Math.max(run.lastIndexOf(" "), run.lastIndexOf("\t")) + 1);
		let end = anchor + ".git".length;
		GIT_SUFFIX.lastIndex = end;
		const suffix = GIT_SUFFIX.exec(text);
		if (suffix !== null) end += suffix[0].length;
		out += `${text.slice(cursor, start)}<git-dir>`;
		cursor = end;
	}
	return cursor === 0 ? text : out + text.slice(cursor);
};

/** A control character a line of text has no use for: every one but the line breaks and the tab. */
const CONTROL = /(?![\n\r\t])\p{Cc}/gu;

/** A GitHub token by its shape: a classic or app token, or a fine-grained personal access token, glued or not. */
const TOKEN_SHAPE = /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g;

/**
 * The one scrub for text that quotes git: a remote's credential (`GitRemote.redactText`), then each path of
 * `options.paths` as its label (a path too short or too bare to name a place, such as `/`, is skipped), then the
 * token's value as `<token>`, then any path through a `.git` directory (`<git-dir>`) and any GitHub token by its
 * shape (`<token>`), and each control character but a line break and a tab as a space (a fact's name holds the NUL of its
 * member key). The mount, settle and submit messages, the stranded and project-root reads, the check runner's
 * failures and {@link describeFailure} all scrub through here, so no route keeps a copy.
 *
 * @internal
 */
export const scrubText = (text: string, options: ScrubOptions = {}): string => {
	let out = GitRemote.redactText(text);
	for (const [path, label] of options.paths ?? []) if (scrubbablePath(path)) out = out.split(path).join(label);
	if (options.token !== undefined && options.token !== "") out = out.split(options.token).join("<token>");
	return scrubGitDirs(out).replace(TOKEN_SHAPE, "<token>").replace(CONTROL, " ");
};

/** The directories a kit error names (`cwd`, the work tree git found): the paths of its own text. */
const pathsOf = (error: unknown): ReadonlyArray<readonly [string, string]> => {
	if (typeof error !== "object" || error === null) return [];
	const found: Array<readonly [string, string]> = [];
	if ("cwd" in error && typeof error.cwd === "string") found.push([error.cwd, "<checkout>"]);
	if ("workTree" in error && typeof error.workTree === "string") found.push([error.workTree, "<work-tree>"]);
	return found.sort((a, b) => b[0].length - a[0].length);
};

/**
 * A kit git error's text with its output, scrubbed: the error's own `cwd` and work tree, `extra` paths the caller
 * knows, and everything {@link scrubText} takes out. For a front end or a read that has no checkout in hand to scrub
 * by name.
 *
 * @internal
 */
export const scrubbedFailureText = (
	error: { readonly message: string },
	extra: ReadonlyArray<readonly [string, string]> = [],
): string => scrubText(failureText(error), { paths: [...extra, ...pathsOf(error)] });

/**
 * An error's text for a person, for a failure of unknown type (an edge that renders whatever reached it). The kit's git
 * and signing errors read with the output they hold, scrubbed of credentials, checkout paths, git directories and
 * tokens, and anything else as `otherwise` reads it (`ErrorText.describe` by default, which is `ErrorText.withOutput`).
 * This is the one route the JSON error envelope, the CLI's failure report and the other front ends read a failure
 * through.
 *
 * @public
 */
export const describeFailure = (error: unknown, otherwise?: (error: unknown) => string): string =>
	hasOutput(error)
		? scrubbedFailureText(error)
		: otherwise === undefined
			? ErrorText.withOutput(error)
			: otherwise(error);

/** Whether `error` offers `messageWithOutput()`, as the kit's git and signing errors do. */
const hasOutput = (error: unknown): error is { readonly message: string; messageWithOutput(): string } =>
	typeof error === "object" &&
	error !== null &&
	"messageWithOutput" in error &&
	typeof error.messageWithOutput === "function";
