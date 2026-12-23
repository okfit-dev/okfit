import { MarkdownEdit } from "@effected/markdown";
import { Schema } from "effect";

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
	/** The edits, in any order; no two overlap. */
	edits: Schema.Array(MarkdownEdit),
	/**
	 * Whether it may be applied without a person looking at the result. One that leaves something to write (an empty
	 * section) is `false`: a suggestion.
	 */
	safe: Schema.Boolean,
	/** The fixes it is composed with when several are applied at once: `MarkdownFixes.group`. Absent for one on its own. */
	group: Schema.optionalKey(Schema.String),
}) {
	/**
	 * Whether the fix can be applied to `text`: it has an edit, every edit is a range of the text in whole code units, and
	 * no two overlap. Two edits that only touch do not overlap.
	 *
	 * @public
	 */
	static readonly fits = (fix: Pick<DiagnosticFix, "edits">, text: string): boolean => {
		if (fix.edits.length === 0) return false;
		let end = 0;
		for (const { offset, length } of fix.edits.toSorted((a, b) => a.offset - b.offset || a.length - b.length)) {
			if (!Number.isInteger(offset) || !Number.isInteger(length) || length < 0 || offset < end) return false;
			end = offset + length;
			if (end > text.length) return false;
		}
		return true;
	};
}
