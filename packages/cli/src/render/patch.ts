import { Doc, Render } from "@effected/cli-kit";
import type { ChangeSince } from "@okfit/engine";
import { oneLine } from "./text.js";

/** The most lines of one cited file's patch the re-verify prompt prints. */
export const CITED_PATCH_LINES = 200;

/**
 * The patch from its first hunk on: the `diff --git`, `index`, `---` and `+++`
 * lines name the one file the line above already names, and `---`/`+++` would be
 * painted as a removal and an addition. The diff text is file content from a
 * repository that may belong to someone else, and a diff exists to show what
 * changed, so it is drawn revealing: the kit's `Doc.diffText` writes each bidi, invisible, TAG, line-separator and
 * control character, each non-ASCII space look-alike (an NBSP) and, with `escapes: "reveal"`, the control character of
 * an escape sequence as a `<U+XXXX>` marker (painted as a warning), where removing it would draw a tampered line and
 * the original alike. The patch is split here at LF only and every CR stays where it was, so the kit reads the same
 * line ends this count does (a CR directly before an LF is the end of a CRLF line, any other CR is marked), and the
 * line count and the cap see the lines the screen draws. The patch's final break is stripped as `\n` alone: stripping
 * `\r?\n` would take the CR of a CRLF line end and leave the last line's own CR at the very end of the text, where the
 * kit drops one trailing CR unseen. The `+`, `-` and space prefix and the indentation stay.
 */
export const hunksOf = (patch: string): ReadonlyArray<string> => {
	const lines = patch.replace(/\n$/, "").split("\n");
	const first = lines.findIndex((line) => line.startsWith("@@"));
	return first === -1 ? (patch.length === 0 ? [] : lines) : lines.slice(first);
};

/** The hunks as a revealing diff block of at most `cap` lines, the line that says what was cut not counted. */
export const hunksDoc = (hunks: ReadonlyArray<string>, cap?: number) =>
	Doc.diffText(hunks.join("\n"), { escapes: "reveal", ...(cap === undefined ? {} : { cap }) });

/** What a patch is measured from: the verified version, or the last commit before the verification when that is in none. */
export const sinceText = (change: Extract<ChangeSince, { readonly _tag: "diff" }>): string =>
	change.approximate === true
		? `changed since ${oneLine(change.baseline)} (the last commit before the verification; the verified version was not found in git):`
		: `changed since ${oneLine(change.baseline)}:`;

/** The lines of a patch for a terminal, without colour, nothing hidden left unmarked. */
export const patchText = (patch: string, cap?: number): string => {
	const hunks = hunksOf(patch);
	return hunks.length === 0
		? "(no textual difference)"
		: Render.plain(
				hunksDoc(hunks, cap !== undefined && hunks.length > cap ? cap : undefined),
				Render.contextOf({ audience: "human", width: 80 }),
			).replace(/\n$/, "");
};
