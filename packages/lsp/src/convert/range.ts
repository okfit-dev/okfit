/**
 * `DiagnosticRange` (core) to LSP `Range`/`Location` conversion: zero-based
 * line and UTF-16 character on both sides, so no unit conversion happens at
 * the boundary -- only the end position needs computing from the range's
 * `offset + length`, the same technique `convert/diagnostic.ts`'s
 * `toLspDiagnostic` uses for a diagnostic's end position.
 *
 * @packageDocumentation
 */
import type { SourceIndex } from "@effected/source";
import { LineIndex } from "@effected/source";
import type { DiagnosticRange } from "@okfit/core";
import type { Location, Range } from "../protocol/types.js";

/**
 * `text` as a line index: a string is scanned for its line starts now, an index is returned as it is.
 *
 * @internal
 */
export const asSourceIndex = (text: string | SourceIndex): SourceIndex =>
	typeof text === "string" ? LineIndex.make(text) : text;

/**
 * `range` as an LSP `Range` over `text`, the source of the file `range`
 * points into, or over that source's line index. The start comes straight
 * from `range.line`/`range.character`; the end is computed by re-mapping
 * `range.offset + range.length` through `text` so a multi-line span ends on
 * the correct later line.
 *
 * @remarks
 * A string is rescanned for its line starts on every call. A caller converting
 * more than one range over one file passes the file's line index instead (a
 * parsed document's `lineIndex`, or `LineIndex.make(text)` once): the answers
 * are the same and the scan happens once.
 *
 * @internal
 */
export const toLspRange = (text: string | SourceIndex, range: DiagnosticRange): Range => {
	const start = { line: range.line, character: range.character };
	const end = asSourceIndex(text).positionAt(range.offset + range.length);
	return { start, end: { line: end.line, character: end.character } };
};

/**
 * `range` as an LSP `Location` at `uri`, over `text`, the source of the file
 * `range` points into, or over that source's line index; see {@link toLspRange}.
 * A string is rescanned on every call.
 *
 * @internal
 */
export const toLspLocation = (uri: string, text: string | SourceIndex, range: DiagnosticRange): Location => ({
	uri,
	range: toLspRange(text, range),
});
