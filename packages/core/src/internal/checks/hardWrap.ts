import type { MarkdownNode, Paragraph } from "@effected/markdown";
import { MarkdownDocument, MarkdownEdit } from "@effected/markdown";
import { Result } from "effect";
import type { LintCode } from "../../Diagnostic.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import { DiagnosticFix } from "../../DiagnosticFix.js";
import { Suppressions } from "../../Suppressions.js";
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

/**
 * A line that is one of its own to some tool and text to Markdown: a container directive (`:::note`), an admonition or a
 * tab (`!!! note`, `??? note`, `=== "Tab"`), a kramdown attribute list (`{: .class}`), a template tag (`{% note %}`), the
 * definition of a term (`: What it is`) or of an abbreviation (`*[HTML]: ...`).
 */
const FOREIGN_LINE = /^(?::::|!!!|\?\?\?|===\+?[ \t]+"|\{[:%]|:[ \t]|\*\[[^\]\r\n]+\]:)/;

/** A line that defines a term: each line above it is a term of its own. */
const TERM_DEFINITION = /^[ \t>]*:[ \t]/m;

/**
 * A line that a renderer may take for a new block where the paragraph of a list item, a block quote or a footnote goes on
 * without the container's indentation or mark, and the parser here does not. For GitHub that is a tag, a list marker or the
 * definition of a footnote; for markdown-it, which VS Code previews with, any block, however far the line is indented.
 */
const INTERRUPTS = /^(?:[<>#]|=+$|`{3}|~{3}|(?:[-*_][ \t]*){3}|[-+*](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|\[\^)/;

/**
 * White space, less the blanks, or a character nobody sees, beside a line ending: renderers do not agree on it. Nor do they
 * on a backslash there that is no line break to this parser.
 */
const ODD_BEFORE = /[\s\p{Cf}\\]$/u;
const ODD_AFTER = /^[\s\p{Cf}]/u;

/** The box of a task with nothing beside it, which is no task until something follows on its line. */
const LONE_BOX = /^\[[ \txX]\]$/;

/** A tab after the mark of a container: readers do not agree on whether what follows is indented code. */
const MARKED_WITH_TAB = /[-+*.)>:] *\t[ \t]*$/;

/** An element whose line breaks are shown. */
const PRESERVES = /<(\/?)(pre|textarea|listing|xmp|plaintext)(?=[\s/>]|$)/gi;

/** What {@link PRESERVES} finds, to ask whether there is any. */
const MAY_PRESERVE = new RegExp(PRESERVES.source, "i");

/** markdownlint's comment about the line after it, wherever it stands: markdownlint looks for it in the text. */
const NEXT_LINE_COMMENT = /<!--\s*markdownlint-disable-next-line(?=\s|-->)/gi;

/** A line that opens or closes a block of mathematics, whose lines are not prose. */
const MATH_FENCE = /^[ \t>]*\$\$[ \t]*$/m;

/** A line that starts with mathematics, which a reader of it sets apart from the lines around it. */
const MATH_LINE = /^[ \t>]*\$\$/m;

/** A line that some readers take for the one under a table's header. */
const DELIMITER_ROW = /^[ \t>|:]*-[|: \t-]*$/m;

/** A character of a script written without spaces between words, or of its punctuation. */
const UNSPACED =
	/[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Bopomofo}\p{Script_Extensions=Yi}\p{Script_Extensions=Thai}\p{Script_Extensions=Lao}\p{Script_Extensions=Khmer}\p{Script_Extensions=Myanmar}\p{Script_Extensions=Tibetan}\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u;

/** What in a line is a letter, a digit or a character of such a script: markup and other punctuation are passed over. */
const WORD = new RegExp(`${UNSPACED.source}|[\\p{L}\\p{N}]`, "gu");

/** The start and the end of a stretch of a source. */
type Stretch = readonly [start: number, end: number];

/** Where a block stands. */
interface Place {
	/** How many block quotes it is in. */
	readonly quotes: number;
	/** Whether a block quote starts with it. */
	readonly leadsQuote: boolean;
	/** Whether it stands in a list item, a block quote or a footnote, or directly below one, where some readers go on with it. */
	readonly isNested: boolean;
	/** Whether a list item that is no task starts with it. */
	readonly leadsItem: boolean;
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

const isContainer = ({ type }: MarkdownNode): boolean =>
	type === "list" || type === "blockquote" || type === "footnoteDefinition";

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
				const isFirst = above === undefined;
				const isBelowContainer =
					above !== undefined && isContainer(above) && above.position.end.line + 1 >= child.position.start.line;
				above = child;
				return paragraphsOver(child, {
					quotes: place.quotes + (isQuote ? 1 : 0),
					leadsQuote: isQuote && isFirst,
					isNested: node.type !== "root" || isBelowContainer,
					leadsItem: node.type === "listItem" && node.checked === undefined && isFirst,
					isDisputed,
				});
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

/** The zero-based lines a comment above them speaks of, okfit's or markdownlint's. */
const linesSpokenOf = (document: MarkdownDocument): ReadonlySet<number> => {
	const { source, lineIndex } = document;
	const lines = new Set(
		Suppressions.mayHold(source)
			? Suppressions.of(document).flatMap(({ line }) => (line === undefined ? [] : [line]))
			: [],
	);
	for (const { index } of source.matchAll(NEXT_LINE_COMMENT)) {
		const close = source.indexOf("-->", index);
		lines.add(lineIndex.positionAt(index).line + 1);
		if (close >= 0) lines.add(lineIndex.positionAt(close).line + 1);
	}
	return lines;
};

/** Where the text between two tags shows its line breaks, from the start of the first tag to the start of the second. */
const preservedIn = (root: MarkdownNode, source: string): ReadonlyArray<Stretch> => {
	if (!MAY_PRESERVE.test(source)) return [];
	const spans: Array<Stretch> = [];
	let open: { readonly name: string; readonly at: number } | undefined;
	for (const node of inlinesOf(root)) {
		if (node.type !== "html") continue;
		const { start, end } = node.position;
		for (const { 1: slash, 2: tag = "", index } of source.slice(start.offset, end.offset).matchAll(PRESERVES)) {
			const name = tag.toLowerCase();
			if (slash === "") open ??= { name, at: start.offset + index };
			else if (open?.name === name) {
				spans.push([open.at, start.offset + index]);
				open = undefined;
			}
		}
	}
	return open === undefined ? spans : [...spans, [open.at, source.length]];
};

/** How the lines of a paragraph are joined. */
interface Joins {
	readonly paragraph: Paragraph;
	/** One edit for each line ending that no reader sees; none for a paragraph that is not wrapped. */
	readonly edits: ReadonlyArray<MarkdownEdit>;
	/** Whether one space for each of them is right, as far as the lines alone can tell. */
	readonly isClear: boolean;
}

/**
 * Whether what starts a line of a code span that goes over it is its containers' alone. White space beside a line ending
 * is no part of the text; in a code span, renderers do not agree whether it is.
 */
const isContainersOwn = (prefix: string, { paragraph, quotes, leadsItem }: Placed): boolean => {
	const column = paragraph.position.start.column - 1;
	if (quotes > 0) return prefix === "> ".repeat(quotes) && prefix.length === column;
	// The first paragraph of an item starts where the item's text does. Any other may be indented itself.
	return prefix.length === column && (column === 0 || (leadsItem && /^ *$/.test(prefix)));
};

/**
 * Whether the quote mark of a line stands so much further in than that of the paragraph's first line, `lead`, that some
 * readers take it for text.
 */
const isFarQuote = (lead: string, prefix: string): boolean => {
	const mark = prefix.indexOf(">");
	return mark >= 0 && (mark - lead.indexOf(">") >= 4 || prefix.slice(0, mark).includes("\t"));
};

const joinsOf = (source: string, placed: Placed): Joins => {
	const { paragraph, quotes, leadsQuote, leadsItem, isNested, isDisputed } = placed;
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
	const edits: Array<MarkdownEdit> = [];
	// A comment in the text may speak to a linter of its line, or of what follows it on the line.
	let isClear =
		!isDisputed &&
		![DELIMITER_ROW, TERM_DEFINITION, MATH_LINE].some((line) => line.test(text)) &&
		!text.includes("<!--");
	const { offset: last } = paragraph.position.end;
	const below = /(?:\r\n?|\n)([^\r\n]*)/y;
	below.lastIndex = pastBlanks(source, last);
	if (isNested && DELIMITER_ROW.test(below.exec(source)?.[1] ?? "")) isClear = false;
	const lead = source.slice(start - paragraph.position.start.column + 1, start);
	if (isNested && MARKED_WITH_TAB.test(lead)) isClear = false;
	const endings = [...text.matchAll(LINE_ENDING)];
	let line = start;
	endings.forEach(({ 0: ending, index }, count) => {
		const at = start + index;
		const from = beforeBlanks(source, at);
		const after = at + ending.length;
		const next = pastPrefix(source, after, quotes);
		const before = source.slice(line, from);
		const following = source.slice(next, beforeBlanks(source, start + (endings[count + 1]?.index ?? text.length)));
		const isFirst = line === start;
		line = next;
		while ((holders[holder]?.position.end.offset ?? Number.POSITIVE_INFINITY) <= at) holder++;
		const held = holders[holder];
		const within = held !== undefined && held.position.start.offset <= at ? held.type : undefined;
		const isKept =
			within === "break" ||
			tags.has(from) ||
			(isFirst && leadsQuote && CALLOUT.test(before)) ||
			FOREIGN_LINE.test(before) ||
			FOREIGN_LINE.test(following);
		if (
			(within !== "break" && ODD_BEFORE.test(before)) ||
			ODD_AFTER.test(following) ||
			(isNested && INTERRUPTS.test(following)) ||
			isFarQuote(lead, source.slice(after, next))
		)
			isClear = false;
		if (isFirst && leadsItem && LONE_BOX.test(before)) isClear = false;
		if (isKept) return;
		edits.push(MarkdownEdit.make({ offset: from, length: next - from, content: " " }));
		if (meetsUnspaced(before, following)) isClear = false;
		if (within === "inlineCode" && (from < at || !isContainersOwn(source.slice(after, next), placed))) isClear = false;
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

const childrenOf = (node: MarkdownNode): ReadonlyArray<MarkdownNode> => ("children" in node ? node.children : []);

/** The fields of a block, without its place and its children. */
const ownOf = (node: MarkdownNode): string =>
	JSON.stringify(Object.entries(node).filter(([key]) => key !== "position" && key !== "children"));

/**
 * The stretches of the document, before its paragraphs were joined, that hold what the join changed: a paragraph that no
 * longer says the same, or a block that became another. Where the number of blocks changed, only the first is known.
 */
const changedStretches = (before: MarkdownNode, after: MarkdownNode): ReadonlyArray<Stretch> => {
	const all: Stretch = [before.position.start.offset, before.position.end.offset];
	if (before.type !== after.type) return [all];
	if (before.type === "paragraph") return JSON.stringify(said(before)) === JSON.stringify(said(after)) ? [] : [all];
	const [left, right] = [childrenOf(before), childrenOf(after)];
	const changed = left.flatMap((child, index) => {
		const other = right[index];
		return other === undefined ? [] : changedStretches(child, other);
	});
	if (left.length === right.length) return ownOf(before) === ownOf(after) ? changed : [all];
	// The paragraph to blame is in the first block that differs, or in the one above it.
	const [first] = changed;
	return [[all[0], first?.[1] ?? all[1]]];
};

/** How often the joined text is parsed again after paragraphs were left out of it. */
const ROUNDS = 8;

/**
 * Which of the paragraphs can be joined, all at once, without changing what the document says: the joined text is parsed,
 * and a paragraph it is not the same for is left as it is. None, when that does not settle.
 */
const settled = ({ source, root }: MarkdownDocument, clear: ReadonlyArray<Joins>): ReadonlySet<Paragraph> => {
	let kept = clear;
	for (let round = 0; round < ROUNDS && kept.length > 0; round++) {
		const joined = Result.getOrUndefined(
			MarkdownDocument.parseResult(
				DiagnosticFix.applyAll(
					source,
					kept.flatMap(({ edits }) => edits),
				),
				OPTIONS,
			),
		);
		if (joined === undefined) break;
		const changed = changedStretches(root, joined.root);
		if (changed.length === 0) return new Set(kept.map(({ paragraph }) => paragraph));
		// In document order, and a stretch is in no other, so one pass finds what is in them.
		let at = 0;
		const isChanged = ({ paragraph }: Joins): boolean => {
			while ((changed[at]?.[1] ?? Number.POSITIVE_INFINITY) <= paragraph.position.start.offset) at++;
			return (changed[at]?.[0] ?? Number.POSITIVE_INFINITY) < paragraph.position.end.offset;
		};
		const rest = kept.filter((one) => !isChanged(one));
		if (rest.length === kept.length) break;
		kept = rest;
	}
	return new Set();
};

/**
 * `hard-wrapped-paragraph`: a finding for each paragraph that is written over more source lines than its reader sees,
 * whatever its lines' length. A line break the author asked for is none, nor is a line that means something to a tool that
 * reads Markdown: the first of an alert or a callout (`[!NOTE]`), a directive or an admonition, a block of mathematics. A
 * `.mdx` file is not judged, since its imports read as paragraphs.
 *
 * The fix joins the lines with one space. It is offered only where the joined document, parsed again, says the same, and
 * where nothing known says that another reader or a linter's comment tells the lines apart. Text without spaces between
 * words (Chinese, Japanese, Thai) gets none beside a line ending: a space there would be the fix's own.
 */
export const hardWrapFindings = (
	file: string,
	document: MarkdownDocument | undefined,
): ReadonlyArray<Located & { readonly fix?: DiagnosticFix }> => {
	if (document === undefined || /\.mdx$/i.test(file)) return [];
	const { source, root } = document;
	const top = { quotes: 0, leadsQuote: false, isNested: false, leadsItem: false, isDisputed: false };
	const wrapped = paragraphsOver(root, top)
		.map((placed) => joinsOf(source, placed))
		.filter(({ edits }) => edits.length > 0);
	if (wrapped.length === 0) return [];
	const spokenOf = [...linesSpokenOf(document)];
	const preserved = preservedIn(root, source);
	const isHeld = ({ paragraph: { position }, edits }: Joins): boolean =>
		spokenOf.some((line) => position.start.line - 1 <= line && line <= position.end.line - 1) ||
		preserved.some(([from, to]) => edits.some(({ offset }) => from < offset && offset < to));
	const joinable = settled(
		document,
		wrapped.filter((one) => one.isClear && !isHeld(one)),
	);
	return wrapped.map(({ paragraph, edits }) => {
		const { start, end } = paragraph.position;
		return {
			message: `The paragraph is hard-wrapped: ${edits.length} line ${edits.length === 1 ? "break" : "breaks"} in the source that its reader does not see`,
			range: DiagnosticRange.fromDocument(document, start.offset, end.offset - start.offset),
			...(joinable.has(paragraph)
				? { fix: DiagnosticFix.make({ title: "Join the wrapped lines of the paragraph", edits, safe: true }) }
				: {}),
		};
	});
};
