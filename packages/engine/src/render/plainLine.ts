import { UntrustedText } from "@effected/kit";

/**
 * Text from another repository as one plain line: the kit's `UntrustedText.line` with no cap. Invisible, bidi and TAG
 * characters are removed, every C0 and C1 control character and line break turns into a space, runs of whitespace
 * collapse to one space and the ends are trimmed. An escape sequence loses its ESC but keeps its visible text
 * (`[31m`). Pure; no terminal is assumed. Cut it where an answer has a limit with `UntrustedText.line(text, { limit })`.
 *
 * @public
 */
export const plainLine = (text: string): string => UntrustedText.line(text, { limit: Number.POSITIVE_INFINITY });

/**
 * The longest piece of prose from a bundle's files an answer carries; a longer one is cut and ends with `…`.
 *
 * @public
 */
export const UNTRUSTED_LINE_CAP = 500;

/**
 * Text that originates in a bundle's files as one plain line: the kit's `UntrustedText.line`, cut to
 * {@link UNTRUSTED_LINE_CAP} characters (the ellipsis counted) with a last character of `…` when cut.
 *
 * @public
 */
export const untrustedLine = (text: string): string => UntrustedText.line(text, { limit: UNTRUSTED_LINE_CAP });

/** What stands where {@link errorLine} left text out. */
const GAP = " … ";

/** The most of a cut error's end that {@link errorLine} keeps. */
const KEPT_END = 200;

/**
 * An error's text as one plain line of at most `limit` characters. A longer one loses its middle, not its end: what went
 * wrong often stands last, after the steps that led to it.
 *
 * @internal
 */
export const errorLine = (text: string, limit: number = UNTRUSTED_LINE_CAP): string => {
	const line = plainLine(text);
	if (line.length <= limit) return line;
	const end = line.slice(UntrustedText.cutAt(line, line.length - Math.min(KEPT_END, Math.floor(limit / 2))));
	const start = line.slice(0, UntrustedText.cutAt(line, limit - GAP.length - end.length));
	return plainLine(`${start}${GAP}${end}`);
};

/** Room for the count that ends a {@link problemsLine} which does not name every problem. */
const COUNT_ROOM = 20;

/**
 * Problems as one plain line of at most {@link UNTRUSTED_LINE_CAP} characters: as many whole ones as fit, then how many
 * more there are. The first is always named, without its middle when it is too long by itself.
 *
 * @internal
 */
export const problemsLine = (problems: ReadonlyArray<string>): string => {
	const all = problems.map(plainLine).join("; ");
	const [first, ...others] = problems;
	if (first === undefined || all.length <= UNTRUSTED_LINE_CAP) return all;
	if (others.length === 0) return errorLine(first);
	const room = UNTRUSTED_LINE_CAP - COUNT_ROOM;
	let named = errorLine(first, room);
	let count = 1;
	for (const problem of others) {
		const longer = `${named}; ${plainLine(problem)}`;
		if (longer.length > room) break;
		named = longer;
		count += 1;
	}
	return `${named}; and ${problems.length - count} more`;
};
