import type { FoundSecret } from "@okfit/core";
import { Bundle } from "@okfit/core";
import { Option, Result } from "effect";

/** What stands where a secret was. It is a plain YAML scalar, so a masked value still parses. @public */
export const SECRET_MASK = "<secret masked by okfit>";

interface Span {
	readonly start: number;
	readonly end: number;
}

/** What a line of frontmatter keeps: its indentation, its list dashes and its key. */
const LINE_LEAD = /^\s*(?:- +)*(?:[^\s:#"'[{&*!|>%@`-][^:]*:(?:[ \t]+|$))?/;

/**
 * The spans to mask in the frontmatter for one secret: the value on every line it touches. A rule can match from the middle
 * of a quoted value, or take in the key, and what is left of the line would no longer be YAML. A secret that is all in the
 * key takes the whole line.
 */
const frontmatterSpans = (text: string, { start, end }: Span, limit: number): ReadonlyArray<Span> => {
	const spans: Array<Span> = [];
	let at = text.lastIndexOf("\n", start - 1) + 1;
	while (at < Math.min(end, limit)) {
		const next = text.indexOf("\n", at);
		const lineEnd = next === -1 ? text.length : next;
		const line = text.slice(at, lineEnd).replace(/\r$/, "");
		const from = at + (LINE_LEAD.exec(line)?.[0].length ?? 0);
		const to = at + line.length;
		if (end <= from) spans.push({ start: at, end: to });
		else if (from < to && !/^---\s*$/.test(line)) spans.push({ start: from, end: to });
		at = lineEnd + 1;
	}
	return spans;
};

/**
 * `text` with {@link SECRET_MASK} in place of each secret, or `undefined` when one of them names no place in it, and so
 * nothing of the text can be shown. In the frontmatter the whole value on the line goes.
 *
 * @public
 */
export const maskSecrets = (text: string, found: ReadonlyArray<FoundSecret>): string | undefined => {
	const document = Result.getOrUndefined(Bundle.parseDocument(text));
	const bodyStart =
		document === undefined ? 0 : (Option.getOrUndefined(document.frontmatter)?.position.end.offset ?? 0);
	const spans: Array<Span> = [];
	for (const { range } of found) {
		if (range === undefined) return undefined;
		const span = { start: range.offset, end: range.offset + range.length };
		if (span.start < bodyStart) spans.push(...frontmatterSpans(text, span, bodyStart));
		if (span.end > bodyStart) spans.push({ start: Math.max(span.start, bodyStart), end: span.end });
	}
	let masked = "";
	let at = 0;
	for (const { start, end } of spans.toSorted((a, b) => a.start - b.start || b.end - a.end)) {
		if (start >= at) masked += `${text.slice(at, start)}${SECRET_MASK}`;
		at = Math.max(at, end);
	}
	return masked + text.slice(at);
};
