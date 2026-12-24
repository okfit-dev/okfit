import type { MarkdownNode, Paragraph } from "@effected/markdown";
import { MarkdownDocument, MarkdownEdit } from "@effected/markdown";
import { Result } from "effect";
import type { LintCode } from "../../Diagnostic.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import { DiagnosticFix } from "../../DiagnosticFix.js";
import { OPTIONS } from "../reserved.js";
import type { Located } from "./located.js";

/** The code of {@link hardWrapFindings}. */
export const HARD_WRAPPED_CODE = "hard-wrapped-paragraph" satisfies LintCode;

const LINE_ENDING = /\r\n?|\n/g;

const isBlank = (character: string | undefined): boolean => character === " " || character === "\t";

/** The offset after the spaces and tabs at `at`. */
const pastBlanks = (text: string, at: number): number => {
	let end = at;
	while (isBlank(text[end])) end++;
	return end;
};

/** The offset where the spaces and tabs before `at` start. */
const beforeBlanks = (text: string, at: number): number => {
	let start = at;
	while (start > 0 && isBlank(text[start - 1])) start--;
	return start;
};

/** A tag that breaks the line for the reader. */
const BR = /^<br\s*\/?>$/i;

/** The first line of a GitHub alert or an Obsidian callout, which ends where its line does. */
const CALLOUT = /^\[![^\]\r\n]+\]/;

/** A container directive (`:::note`), which is a line of its own to the tools that read it and text to Markdown. */
const DIRECTIVE = /^:::/;

/** A line that opens or closes a block of mathematics, whose lines are not prose. */
const MATH_FENCE = /^[ \t>]*\$\$[ \t]*$/m;

/** A line that some readers take for the one under a table's header. */
const DELIMITER_ROW = /^[ \t>|:]*-[|: \t-]*$/m;

/** A character of a script written without spaces between words, or of its punctuation. */
const UNSPACED =
	/[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Bopomofo}\p{Script_Extensions=Yi}\p{Script_Extensions=Thai}\p{Script_Extensions=Lao}\p{Script_Extensions=Khmer}\p{Script_Extensions=Myanmar}\p{Script_Extensions=Tibetan}\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u;

/** What in a line is a letter, a digit or a character of such a script: markup and other punctuation are passed over. */
const WORD = new RegExp(`${UNSPACED.source}|[\\p{L}\\p{N}]`, "gu");

/** Where a block stands. */
interface Place {
	/** How many block quotes it is in. */
	readonly quotes: number;
	/** Whether a block quote starts with it. */
	readonly leadsQuote: boolean;
	/** Whether it stands, with no blank line between, below a block that readers of Markdown end at different places. */
	readonly isDisputed: boolean;
}

interface Placed extends Place {
	readonly paragraph: Paragraph;
}

/**
 * Whether readers disagree about where `node` ends when no blank line follows: a link definition, which some let any block
 * interrupt, a table, and an underlined heading, which some read as the header of a table.
 */
const endsUnclearly = (node: MarkdownNode): boolean =>
	node.type === "definition" || node.type === "table" || (node.type === "heading" && node.headingStyle === "setext");

/** Every paragraph that is written over more than one line, in document order. */
const paragraphsOver = (node: MarkdownNode, place: Place): ReadonlyArray<Placed> => {
	if (node.type === "paragraph")
		return node.position.start.line === node.position.end.line ? [] : [{ paragraph: node, ...place }];
	switch (node.type) {
		case "root":
		case "blockquote":
		case "list":
		case "listItem":
		case "footnoteDefinition": {
			const isQuote = node.type === "blockquote";
			let above: MarkdownNode | undefined;
			let { isDisputed } = place;
			return node.children.flatMap((child: MarkdownNode) => {
				if (above !== undefined)
					isDisputed = (isDisputed || endsUnclearly(above)) && above.position.end.line + 1 >= child.position.start.line;
				const leadsQuote = isQuote && above === undefined;
				above = child;
				return paragraphsOver(child, { quotes: place.quotes + (isQuote ? 1 : 0), leadsQuote, isDisputed });
			});
		}
		default:
			return [];
	}
};

/** The nodes in `node` a line ending may belong to. */
const inlinesOf = (node: MarkdownNode): ReadonlyArray<MarkdownNode> => [
	node,
	...("children" in node ? node.children.flatMap(inlinesOf) : []),
];

/** The offset after the block quote marks and the indentation that start a line at `at`. */
const pastPrefix = (source: string, at: number, quotes: number): number => {
	let end = pastBlanks(source, at);
	// A lazy line leaves some of the marks out.
	for (let quote = 0; quote < quotes && source[end] === ">"; quote++) end = pastBlanks(source, end + 1);
	return end;
};

/** Whether a space between two lines would stand beside text of a script that puts none between words. */
const meetsUnspaced = (before: string, after: string): boolean =>
	[before.match(WORD)?.at(-1), after.match(WORD)?.[0]].some(
		(character) => character !== undefined && UNSPACED.test(character),
	);

/** How the lines of a paragraph are joined. */
interface Joins {
	readonly paragraph: Paragraph;
	/** One edit for each line ending that no reader sees; none for a paragraph that is not wrapped. */
	readonly edits: ReadonlyArray<MarkdownEdit>;
	/** Whether one space for each of them is right, as far as the lines alone can tell. */
	readonly isClear: boolean;
}

const joinsOf = (source: string, { paragraph, quotes, leadsQuote, isDisputed }: Placed): Joins => {
	const start = paragraph.position.start.offset;
	const text = source.slice(start, paragraph.position.end.offset);
	if (MATH_FENCE.test(text)) return { paragraph, edits: [], isClear: false };
	const inlines = inlinesOf(paragraph);
	const tags = new Set(
		inlines.flatMap((node) => (node.type === "html" && BR.test(node.value) ? [node.position.end.offset] : [])),
	);
	// In document order, and none is in another.
	const holders = inlines.filter(({ type }) => type === "break" || type === "inlineCode");
	let holder = 0;
	const column = paragraph.position.start.column - 1;
	const edits: Array<MarkdownEdit> = [];
	let isClear = !isDisputed && !DELIMITER_ROW.test(text);
	const endings = [...text.matchAll(LINE_ENDING)];
	let line = start;
	endings.forEach(({ 0: ending, index }, count) => {
		const at = start + index;
		const from = beforeBlanks(source, at);
		const after = at + ending.length;
		const next = pastPrefix(source, after, quotes);
		const before = source.slice(line, from);
		const following = source.slice(next, start + (endings[count + 1]?.index ?? text.length));
		const isFirst = line === start;
		line = next;
		while ((holders[holder]?.position.end.offset ?? Number.POSITIVE_INFINITY) <= at) holder++;
		const held = holders[holder];
		const within = held !== undefined && held.position.start.offset <= at ? held.type : undefined;
		const isKept =
			within === "break" ||
			tags.has(from) ||
			(isFirst && leadsQuote && CALLOUT.test(before)) ||
			DIRECTIVE.test(before) ||
			DIRECTIVE.test(following);
		if (isKept) return;
		edits.push(MarkdownEdit.make({ offset: from, length: next - from, content: " " }));
		if (meetsUnspaced(before, following)) isClear = false;
		if (within !== "inlineCode") return;
		// White space beside a line ending is no part of the text; in a code span, renderers do not agree whether it is. So
		// there may be none but the marks and the indentation of the containers.
		const prefix = source.slice(after, next);
		const isPlain = prefix === "" || (prefix.length === column && prefix.split(">").length === quotes + 1);
		if (from < at || !isPlain) isClear = false;
	});
	return { paragraph, edits, isClear };
};

/** A text with each line ending in it, and the white space beside it, as one space. */
const softened = (value: string): string => {
	const lines = value.split(LINE_ENDING);
	return lines
		.map((line, index) =>
			line.slice(
				index === 0 ? 0 : pastBlanks(line, 0),
				index === lines.length - 1 ? line.length : beforeBlanks(line, line.length),
			),
		)
		.join(" ");
};

/** What a paragraph says, as a value to compare: its tree without places, a line ending in text the same as a space. */
const said = (node: MarkdownNode): unknown => {
	const {
		position: _position,
		children,
		...fields
	} = node as MarkdownNode & {
		readonly children?: ReadonlyArray<MarkdownNode>;
	};
	const soft = (key: string) => (key === "value" && node.type === "text") || key === "label";
	const own = Object.entries(fields).map(([key, value]) => [
		key,
		soft(key) && typeof value === "string" ? softened(value) : value,
	]);
	return children === undefined ? own : [own, children.map(said)];
};

/**
 * Compares the blocks of a document before and after its paragraphs were joined. The answer is the paragraphs that no
 * longer say the same, or `undefined` when a block itself became another.
 */
const changedParagraphs = (before: MarkdownNode, after: MarkdownNode): ReadonlySet<MarkdownNode> | undefined => {
	const changed = new Set<MarkdownNode>();
	const keeps = (a: MarkdownNode, b: MarkdownNode): boolean => {
		if (a.type !== b.type) return false;
		if (a.type === "paragraph") {
			if (JSON.stringify(said(a)) !== JSON.stringify(said(b))) changed.add(a);
			return true;
		}
		const childrenOf = (node: MarkdownNode): ReadonlyArray<MarkdownNode> => ("children" in node ? node.children : []);
		const [left, right] = [childrenOf(a), childrenOf(b)];
		const shallow = (node: MarkdownNode) =>
			JSON.stringify(Object.entries(node).filter(([key]) => key !== "position" && key !== "children"));
		return (
			shallow(a) === shallow(b) &&
			left.length === right.length &&
			left.every((child, index) => {
				const other = right[index];
				return other !== undefined && keeps(child, other);
			})
		);
	};
	return keeps(before, after) ? changed : undefined;
};

/**
 * `hard-wrapped-paragraph`: a finding for each paragraph that is written over more source lines than its reader sees,
 * whatever its lines' length. A line break the author asked for is none, nor is a line that means something to a tool that
 * reads Markdown: the first of an alert or a callout (`[!NOTE]`), a `:::` directive, a block of mathematics. A `.mdx` file
 * is not judged, since its imports read as paragraphs.
 *
 * The fix joins the lines with one space. It is offered only where the joined document, parsed again, says the same, so it
 * is safe. Text without spaces between words (Chinese, Japanese, Thai) gets none beside a line ending: a space there would
 * be the fix's own.
 */
export const hardWrapFindings = (
	file: string,
	document: MarkdownDocument | undefined,
): ReadonlyArray<Located & { readonly fix?: DiagnosticFix }> => {
	if (document === undefined || /\.mdx$/i.test(file)) return [];
	const { source, root } = document;
	const wrapped = paragraphsOver(root, { quotes: 0, leadsQuote: false, isDisputed: false })
		.map((placed) => joinsOf(source, placed))
		.filter(({ edits }) => edits.length > 0);
	const edits = wrapped.flatMap((one) => (one.isClear ? one.edits : []));
	const joined =
		edits.length === 0
			? undefined
			: Result.getOrUndefined(MarkdownDocument.parseResult(DiagnosticFix.applyAll(source, edits), OPTIONS));
	const changed = joined === undefined ? undefined : changedParagraphs(root, joined.root);
	return wrapped.map(({ paragraph, edits: joins, isClear }) => {
		const { start, end } = paragraph.position;
		return {
			message: `The paragraph is hard-wrapped: ${joins.length} line ${joins.length === 1 ? "break" : "breaks"} in the source that its reader does not see`,
			range: DiagnosticRange.fromDocument(document, start.offset, end.offset - start.offset),
			...(isClear && changed !== undefined && !changed.has(paragraph)
				? { fix: DiagnosticFix.make({ title: "Join the wrapped lines of the paragraph", edits: joins, safe: true }) }
				: {}),
		};
	});
};
