import { MarkdownEdit } from "@effected/markdown";
import { Schema } from "effect";

const SPLIT_PAIR = /^(?:\r\n|[\uD800-\uDBFF][\uDC00-\uDFFF])$/;

/** Whether `at` lies between the two code units of one character or of a `\r\n`. */
const splitsPair = (text: string, at: number): boolean => at > 0 && SPLIT_PAIR.test(text.slice(at - 1, at + 1));

/**
 * A change to a file that settles one of its diagnostics.
 *
 * @remarks
 * The edits are offsets into the text the diagnostic's `range` is over, and they edit the diagnostic's own file and no
 * other. They are applied together or not at all.
 *
 * @public
 */
export class DiagnosticFix extends Schema.Class<DiagnosticFix>("DiagnosticFix")({
	/** What applying it does, as an editor offers it: one line, starting with a verb. */
	title: Schema.String,
	/** The edits, in any order; no two overlap. Inserts at one offset keep their order, before a replacement there. */
	edits: Schema.Array(MarkdownEdit),
	/**
	 * Whether it may be applied without a person looking at the result: it changes how the file is written, not what it
	 * says or what its code holds. Any other is `false`: a suggestion.
	 */
	safe: Schema.Boolean,
	/** The fixes it is composed with when several are applied at once: `MarkdownFixes.group`. Absent for one on its own. */
	group: Schema.optionalKey(Schema.String),
}) {
	/**
	 * Whether the fix can be applied to `text`: it has an edit, every edit is a range of the text in whole code units, no
	 * two overlap, and none starts or ends inside a character (a surrogate pair) or a `\r\n`. Two edits that only touch do
	 * not overlap, and neither do inserts at one offset, with or without a replacement that starts there.
	 *
	 * @public
	 */
	static readonly fits = (fix: Pick<DiagnosticFix, "edits">, text: string): boolean => {
		if (fix.edits.length === 0) return false;
		let end = 0;
		for (const { offset, length } of DiagnosticFix.ordered(fix.edits)) {
			if (!Number.isInteger(offset) || !Number.isInteger(length) || length < 0 || offset < end) return false;
			end = offset + length;
			if (end > text.length || splitsPair(text, offset) || splitsPair(text, end)) return false;
		}
		return true;
	};

	/**
	 * `edits` by offset; at one offset the inserts come first, in the order they were given, and a replacement last. The
	 * order an editor needs too: it applies the edits at one place as they are listed.
	 *
	 * @public
	 */
	static readonly ordered = (edits: ReadonlyArray<MarkdownEdit>): ReadonlyArray<MarkdownEdit> =>
		edits.toSorted((a, b) => a.offset - b.offset || Number(a.length > 0) - Number(b.length > 0));

	/**
	 * `text` with `edits` applied in the order {@link DiagnosticFix.ordered} gives. They are the edits of a fix that
	 * {@link DiagnosticFix.fits} accepts, or of several that do not overlap.
	 *
	 * @public
	 */
	static readonly applyAll = (text: string, edits: ReadonlyArray<MarkdownEdit>): string => {
		const pieces: Array<string> = [];
		let end = 0;
		for (const edit of DiagnosticFix.ordered(edits)) {
			pieces.push(text.slice(end, edit.offset), edit.content);
			end = edit.offset + edit.length;
		}
		return pieces.join("") + text.slice(end);
	};
}
