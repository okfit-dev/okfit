/**
 * The edits behind the two suppress quick fixes: an `okfit-disable-next-line` comment for one line, an
 * `okfit-disable-file` one for the whole file. Each is tried over the text and offered only when the file, read again,
 * holds a comment that covers what was asked and no block of it became another.
 *
 * @packageDocumentation
 */

import type { MarkdownDocument } from "@effected/markdown";
import { MarkdownEdit, MarkdownVisitor } from "@effected/markdown";
import { LineIndex } from "@effected/source";
import type { Suppression } from "@okfit/core";
import { Bundle, Suppressions } from "@okfit/core";
import { Option, Result } from "effect";

/**
 * The document, unless its text starts like frontmatter and has none: a fence that is never closed is a conformance error,
 * and a comment above it would hide that.
 */
const parse = (source: string): MarkdownDocument | undefined => {
	const document = Result.getOrUndefined(Bundle.parseDocument(source));
	return document !== undefined && Option.isNone(document.frontmatter) && /^---(?:[\r\n]|$)/.test(source)
		? undefined
		: document;
};

const withoutBlanks = (text: string): string => text.replace(/\s+/g, "");

interface Shape {
	/** The blocks and spans in order, less text and HTML. */
	readonly nodes: string;
	/** Each run of HTML, without its blanks. */
	readonly html: ReadonlyArray<string>;
}

/** What a comment may not change of a document. */
const shapeOf = (document: MarkdownDocument): Shape | undefined => {
	const nodes: Array<string> = [];
	const html: Array<string> = [];
	for (const event of MarkdownVisitor.walk(document.root)) {
		if (event._tag === "Error") return undefined;
		const { node } = event;
		if (node.type === "html") {
			if (event._tag === "Enter") html.push(withoutBlanks(node.value));
		} else if (node.type !== "text") nodes.push(event._tag === "Enter" ? node.type : "/");
	}
	return { nodes: nodes.join(" "), html };
};

/**
 * Whether `after` is `before` and `comment`: the same blocks, the same HTML, and the comment in no other HTML. A comment
 * inside a tag would end the tag, and one that cuts a tag in two leaves its source as text.
 */
const isUnchanged = (before: Shape, after: Shape, comment: string): boolean => {
	const added = withoutBlanks(comment);
	return (
		after.nodes === before.nodes &&
		after.html.join("").replaceAll(added, "") === before.html.join("").replaceAll(added, "") &&
		after.html.every((run) => !run.includes(added) || /^(?:<!--(?:(?!-->).)*-->)+$/.test(run))
	);
};

/** `edit` when, applied, the file reads as before but for `comment`, which `isWanted` accepts. */
const checked = (
	source: string,
	before: MarkdownDocument,
	edit: MarkdownEdit,
	comment: string,
	isWanted: (comment: Suppression) => boolean,
): Option.Option<MarkdownEdit> => {
	const after = parse(source.slice(0, edit.offset) + edit.content + source.slice(edit.offset + edit.length));
	const was = shapeOf(before);
	const is = after === undefined ? undefined : shapeOf(after);
	return after !== undefined &&
		was !== undefined &&
		is !== undefined &&
		isUnchanged(was, is, comment) &&
		Suppressions.of(after).some(isWanted)
		? Option.some(edit)
		: Option.none();
};

const newlineOf = (source: string): string => (/\r?\n/.exec(source)?.[0] === "\r\n" ? "\r\n" : "\n");

const insertion = (offset: number, content: string): MarkdownEdit => MarkdownEdit.make({ offset, length: 0, content });

const namesCode = ({ codes }: Suppression, code: string): boolean => codes.some(({ text }) => text === code);

/**
 * The comment that suppresses `code` on the zero-based `line`: on a line of its own above, at the line's indentation. A
 * line inside a paragraph, a list or a quote would be cut from what is above it by that, so there the comment goes at the
 * end of the line above. `None` where neither is read as a comment (a code block) or keeps the block whole (a table), and
 * for a line of the frontmatter.
 *
 * @internal
 */
export const suppressOnLine = (source: string, line: number, code: string): Option.Option<MarkdownEdit> => {
	const document = parse(source);
	if (document === undefined) return Option.none();
	const index = LineIndex.make(source);
	const start = index.offsetAt({ line, character: 0 });
	if (start === undefined) return Option.none();
	const comment = `<!-- okfit-disable-next-line ${code} -->`;
	const covers = (at: number) => (found: Suppression) =>
		found.kind === "disable-next-line" && found.line === at && namesCode(found, code);
	const indentation = /[ \t]*/y;
	indentation.lastIndex = start;
	const own = insertion(start, `${indentation.exec(source)?.[0] ?? ""}${comment}${newlineOf(source)}`);
	return Option.orElse(checked(source, document, own, comment, covers(line + 1)), () => {
		// There the comment would make the line above too long itself.
		if (line === 0 || code === "markdown/line-length") return Option.none();
		const end = start - (source[start - 2] === "\r" ? 2 : 1);
		return checked(source, document, insertion(end, ` ${comment}`), comment, covers(line));
	});
};

/**
 * The comment that suppresses `code` in the whole file, first in the body: after the frontmatter, set off by blank lines.
 *
 * @internal
 */
export const suppressInFile = (source: string, code: string): Option.Option<MarkdownEdit> => {
	const document = parse(source);
	if (document === undefined) return Option.none();
	const newline = newlineOf(source);
	const frontmatter = Option.getOrUndefined(document.frontmatter);
	const fenceEnd = frontmatter?.position.end.offset ?? 0;
	const closing = /\r?\n/y;
	closing.lastIndex = fenceEnd;
	const ended = frontmatter === undefined ? "" : (closing.exec(source)?.[0] ?? "");
	const offset = fenceEnd + ended.length;
	const lead = frontmatter === undefined ? "" : ended === "" ? newline + newline : newline;
	const isSetOff = offset === source.length || /[ \t]*(?:\r?\n|$)/y.test(source.slice(offset));
	const comment = `<!-- okfit-disable-file ${code} -->`;
	return checked(
		source,
		document,
		insertion(offset, `${lead}${comment}${newline}${isSetOff ? "" : newline}`),
		comment,
		(found) => found.kind === "disable-file" && namesCode(found, code),
	);
};
