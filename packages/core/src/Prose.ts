import type { MarkdownRange, ProseParagraph } from "@effected/markdown";
import { MarkdownDocument, MarkdownProse } from "@effected/markdown";
import { Option, Result } from "effect";
import { firstIndex, withoutCode } from "./internal/proseSearch.js";
import { findFrontmatterText } from "./internal/yamlPathSpan.js";

/**
 * What a sentence is in its document, read from the block it stands in:
 *
 * - `heading`: a heading.
 * - `procedure-step`: an item of a numbered list.
 * - `list-item`: an item of a bulleted list, one inside a numbered item too.
 * - `explanation`: a paragraph of its own.
 *
 * Whether a whole section is a procedure is its shape's to say (`role`), not this.
 *
 * @public
 */
export type SentenceName = "heading" | "procedure-step" | "list-item" | "explanation";

/**
 * An aside: the text between a pair of parentheses in one sentence, when the opening one starts the sentence or follows a
 * space, so `file(s)` holds none. An aside inside another belongs to the outer one. Parentheses in code are not looked at, and
 * neither is one whose partner is not in the same sentence: an aside that a sentence ends in is none.
 *
 * @public
 */
export interface ProseAside {
	/** The plain text between the two parentheses. */
	readonly text: string;
	/** How many words it holds: all of them, those of an aside inside it too, and at least one. */
	readonly words: number;
	/** Its place in the document's source, the parentheses left out. */
	readonly range: MarkdownRange;
}

/**
 * One sentence of a document.
 *
 * @public
 */
export interface ProseSentence {
	readonly name: SentenceName;
	/** The plain text: no markup, and a line ending in the source is a space. */
	readonly text: string;
	/**
	 * How many words it holds, each of its `asides` counted as one, and a code span too: a hyphenated compound, a path or a
	 * version is also one.
	 */
	readonly words: number;
	/** The text it holds in parentheses, in order: each is one of its words, and has its own count. */
	readonly asides: ReadonlyArray<ProseAside>;
	/** Its place in the document's source, from its first character to its last, with the markup between them. */
	readonly range: MarkdownRange;
	/** The block it stands in. */
	readonly paragraph: ProseParagraph;
}

/**
 * A paragraph of a concept's `title` or `description`. Its `paragraph` maps to the value and not to the document, so take a
 * place in the document from `sourceRange`.
 *
 * @public
 */
export interface ProseField {
	readonly key: "title" | "description";
	readonly paragraph: ProseParagraph;
	/**
	 * The document's source under a span of the paragraph's text: the whole value where the file writes it in another way than
	 * it reads, as a folded or an escaped one.
	 */
	readonly sourceRange: (span: { readonly offset: number; readonly length: number }) => {
		readonly offset: number;
		readonly length: number;
	};
}

/**
 * The prose of one document, read when it is first asked for and once: a check that has nothing to look for pays nothing.
 *
 * @public
 */
export interface DocumentProse {
	/** The paragraphs, list items and headings, in document order, each with its text and its way back to the source. */
	readonly paragraphs: ReadonlyArray<ProseParagraph>;
	/** Their sentences, in order. */
	readonly sentences: ReadonlyArray<ProseSentence>;
	/** The frontmatter's `title` and `description`, which are in neither of the two above. */
	readonly fields: ReadonlyArray<ProseField>;
}

/** A word written in lower case that may open a sentence, since it is a name: `savvy-web/systems`, `utf-8`, `md5`. */
const isName = (word: string): boolean => /[-/#\d]/u.test(word);

const nameOf = ({ kind }: ProseParagraph): SentenceName => {
	switch (kind) {
		case "heading":
			return "heading";
		case "orderedListItem":
			return "procedure-step";
		case "unorderedListItem":
			return "list-item";
		default:
			return "explanation";
	}
};

/**
 * The outermost asides in `hidden` from `start` to `end`, each by the offsets of its two marks, in order. A pair that is no
 * aside, as in `file(s)`, hides none inside it.
 */
const asidesIn = (hidden: string, start: number, end: number): ReadonlyArray<{ open: number; close: number }> => {
	const opened: Array<number> = [];
	const pairs: Array<{ open: number; close: number }> = [];
	for (let at = start; at < end; at++) {
		if (hidden[at] === "(") opened.push(at);
		if (hidden[at] !== ")") continue;
		const open = opened.pop();
		if (open === undefined || (open > start && !/\s/u.test(hidden[open - 1] ?? ""))) continue;
		// A pair ends after every pair inside it.
		while ((pairs.at(-1)?.open ?? -1) > open) pairs.pop();
		pairs.push({ open, close: at });
	}
	return pairs;
};

const sentencesOf = (paragraph: ProseParagraph): ReadonlyArray<ProseSentence> => {
	const name = nameOf(paragraph);
	const words = paragraph.words();
	const hidden = withoutCode(paragraph);
	/** How many words start from `start` up to `end`. */
	const wordsFrom = (start: number, end: number): number =>
		firstIndex(words, ({ offset }) => offset >= end) - firstIndex(words, ({ offset }) => offset >= start);
	return paragraph.sentences.map(({ text, start, range }) => {
		const end = start + text.length;
		const asides = asidesIn(hidden, start, end).flatMap(({ open, close }) => {
			const inside = wordsFrom(open, close);
			if (inside === 0) return [];
			const span = { offset: open + 1, length: close - open - 1 };
			return [{ text: paragraph.text.slice(open + 1, close), words: inside, range: paragraph.sourceRange(span) }];
		});
		const all = wordsFrom(start, end);
		return {
			name,
			text,
			words: asides.reduce((sum, aside) => sum - aside.words + 1, all),
			asides,
			range,
			paragraph,
		};
	});
};

const paragraphsOf = (document: MarkdownDocument): ReadonlyArray<ProseParagraph> =>
	MarkdownProse.of(document, { skip: ["table", "blockquote", "footnoteDefinition", "image"], names: isName })
		.paragraphs;

const fieldsOf = (document: MarkdownDocument): ReadonlyArray<ProseField> => {
	const node = Option.getOrUndefined(document.frontmatter);
	if (node === undefined) return [];
	return (["title", "description"] as const).flatMap((key) => {
		const found = findFrontmatterText(document.source, node, [key]);
		if (found === undefined) return [];
		const parsed = MarkdownDocument.parseResult(found.value);
		if (Result.isFailure(parsed)) return [];
		const { span, start } = found;
		return paragraphsOf(parsed.success).map((paragraph) => ({
			key,
			paragraph,
			sourceRange: (within: Parameters<ProseField["sourceRange"]>[0]) => {
				if (start === undefined) return span;
				const { offset, length } = paragraph.sourceRange(within);
				return { offset: start + offset, length };
			},
		}));
	});
};

class LazyProse implements DocumentProse {
	readonly #document: MarkdownDocument;
	#paragraphs: ReadonlyArray<ProseParagraph> | undefined;
	#sentences: ReadonlyArray<ProseSentence> | undefined;
	#fields: ReadonlyArray<ProseField> | undefined;

	constructor(document: MarkdownDocument) {
		this.#document = document;
	}

	get paragraphs(): ReadonlyArray<ProseParagraph> {
		this.#paragraphs ??= paragraphsOf(this.#document);
		return this.#paragraphs;
	}

	get sentences(): ReadonlyArray<ProseSentence> {
		this.#sentences ??= this.paragraphs.flatMap(sentencesOf);
		return this.#sentences;
	}

	get fields(): ReadonlyArray<ProseField> {
		this.#fields ??= fieldsOf(this.#document);
		return this.#fields;
	}
}

/**
 * A document read as prose, over the kit's `MarkdownProse`.
 *
 * Left out, besides the code blocks, HTML, frontmatter and link definitions that never are prose: tables, blockquotes
 * (someone else's words), footnote definitions and images. A code span stays: a rule that counts words needs it, and one
 * that looks for a phrase reads `codeSpans`.
 *
 * Sentences are split by the kit's rules for English. A sentence goes on after an abbreviation (`e.g.`, `Dr.`, `Fig. 2`), an
 * initial, a dotted acronym and a number that opens it. A version, a decimal and a file name split nothing, since no space
 * follows the dot. A word in lower case opens a sentence only when it is code or holds a hyphen, a slash, a `#` or a digit.
 *
 * A sentence that ends inside a pair of parentheses splits the pair, so neither half is an aside and each word of both
 * counts: `Run it (build first. Then test) today.` is two sentences.
 *
 * @public
 */
export const Prose: {
	/** The prose of `document`. Nothing is read until the value is. */
	readonly of: (document: MarkdownDocument) => DocumentProse;
	/**
	 * How many words the running text inside `range` holds, headings left out: what a section says, its subsections
	 * included, for the section's `bodyRange`. Each word of an aside counts.
	 */
	readonly wordsIn: (prose: DocumentProse, range: MarkdownRange) => number;
} = {
	of: (document) => new LazyProse(document),
	wordsIn: (prose, { offset, length }) =>
		prose.paragraphs
			.filter(({ kind, range }) => kind !== "heading" && range.offset >= offset && range.offset < offset + length)
			.reduce((sum, paragraph) => sum + paragraph.words().length, 0),
};
