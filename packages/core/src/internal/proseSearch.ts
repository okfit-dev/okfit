import type { ProseParagraph } from "@effected/markdown";

/** What stands for each code unit of a code span: a private-use character, which no ordinary pattern asks for. */
const HIDDEN = String.fromCodePoint(0xe000);

/** The paragraph's text with its code spans hidden, each by a stand-in of its length, so every offset stays true. */
export const withoutCode = ({ text, codeSpans }: ProseParagraph): string => {
	if (codeSpans.length === 0) return text;
	const parts: Array<string> = [];
	let from = 0;
	for (const { offset, length } of codeSpans) {
		parts.push(text.slice(from, offset), HIDDEN.repeat(length));
		from = offset + length;
	}
	return [...parts, text.slice(from)].join("");
};

/**
 * The index of the first of `items` that `holds` is true of, or their number, by halving: `holds` must stay true from
 * there to the end.
 */
export const firstIndex = <A>(items: ReadonlyArray<A>, holds: (item: A) => boolean): number => {
	let low = 0;
	let high = items.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (holds(items[middle] as A)) high = middle;
		else low = middle + 1;
	}
	return low;
};
