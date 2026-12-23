import { DiagnosticRange } from "@okfit/core";

/**
 * Where the scanner says a secret is: one-based lines, split at line feeds alone, and one-based UTF-8 byte columns, the
 * end one naming the last byte. Every member may be missing: the scanner's types say so.
 *
 * @internal
 */
export interface ScannerLocation {
	readonly start_line?: number;
	readonly end_line?: number;
	readonly start_column?: number;
	readonly end_column?: number;
}

/** How many UTF-8 bytes a code point takes. A lone surrogate is written as U+FFFD, which takes the three its own range would. */
const bytesOf = (codePoint: number): number =>
	codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;

/** The offset at which one-based line `line` of `source` starts, or `undefined` when there is no such line. */
const lineStart = (source: string, line: number): number | undefined => {
	let at = 0;
	for (let current = 1; current < line; current++) {
		const next = source.indexOf("\n", at);
		if (next === -1) return undefined;
		at = next + 1;
	}
	return at;
};

/** The offset `bytes` UTF-8 bytes past `from`, or `undefined` when the text ends first or the count falls inside a character. */
const afterBytes = (source: string, from: number, bytes: number): number | undefined => {
	let at = from;
	let left = bytes;
	while (left > 0) {
		const codePoint = source.codePointAt(at);
		if (codePoint === undefined) return undefined;
		left -= bytesOf(codePoint);
		at += codePoint > 0xffff ? 2 : 1;
	}
	return left === 0 ? at : undefined;
};

const isPlace = (value: number | undefined): value is number =>
	value !== undefined && Number.isSafeInteger(value) && value >= 1;

/**
 * The range of `source` a scanner's location names, or `undefined` when it names no place in it.
 *
 * @internal
 */
export const rangeOf = (source: string, location: ScannerLocation): DiagnosticRange | undefined => {
	const { start_line, end_line, start_column, end_column } = location;
	if (!isPlace(start_line) || !isPlace(end_line) || !isPlace(start_column) || !isPlace(end_column)) return undefined;
	const first = lineStart(source, start_line);
	const last = lineStart(source, end_line);
	if (first === undefined || last === undefined) return undefined;
	const start = afterBytes(source, first, start_column - 1);
	const end = afterBytes(source, last, end_column);
	return start === undefined || end === undefined || end <= start
		? undefined
		: DiagnosticRange.fromOffset(source, start, end - start);
};
