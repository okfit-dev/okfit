import type { UntrustedTextHazard } from "@effected/kit";
import { UntrustedText } from "@effected/kit";
import type { MarkdownDocument } from "@effected/markdown";
import { MarkdownCode } from "../../CoreCode.js";
import { DiagnosticRange } from "../../Diagnostic.js";

/** okfit's own rule in the `markdown` family; markdownlint has none like it. */
export const INVISIBLE_CHARACTERS_CODE = MarkdownCode.make("markdown/no-invisible-characters");

/** The three flags spelt with tag characters (England, Scotland, Wales): a black flag, the region, a cancel tag. */
const TAG_FLAG =
	/\u{1F3F4}(?:\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F})/gu;

/** Tab, line feed and carriage return: layout in a Markdown file. */
const LAYOUT: ReadonlySet<number> = new Set([0x09, 0x0a, 0x0d]);

/**
 * Whether a hidden character is a stray. The kit already leaves out a joiner that does its work. Direction marks,
 * variation selectors and private use (icon fonts) are part of real writing. A joiner is one too, except after ASCII
 * text, which has no use for it.
 */
const isStray = (source: string, { kind, codePoint, offset }: UntrustedTextHazard): boolean => {
	switch (kind) {
		case "bidi-mark":
		case "variation-selector":
		case "private-use":
			return false;
		case "joiner":
			return offset > 0 && source.charCodeAt(offset - 1) < 0x80;
		default:
			return !LAYOUT.has(codePoint) && !(codePoint === 0xfeff && offset === 0);
	}
};

/** How many different characters a message names. */
const NAMED = 3;

/** Names the characters by number, so the message never holds one. */
const messageOf = (run: ReadonlyArray<UntrustedTextHazard>): string => {
	const names = [...new Set(run.map(({ codePoint }) => `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`))];
	const shown = `${names.slice(0, NAMED).join(", ")}${names.length > NAMED ? ", …" : ""}`;
	const order = run.some(({ kind }) => kind === "bidi");
	return run.length === 1
		? `Invisible character ${shown}${order ? ", which changes the order the text is shown in" : ""}`
		: `${run.length} invisible characters: ${shown}${order ? "; they change the order the text is shown in" : ""}`;
};

/**
 * The stray invisible characters of a whole file, its frontmatter, code and comments with it: one finding for each run
 * of them.
 */
export const invisibleCharacterFindings = (
	document: MarkdownDocument,
): ReadonlyArray<{ readonly code: MarkdownCode; readonly message: string; readonly range: DiagnosticRange }> => {
	const { source } = document;
	const hazards = UntrustedText.hazards(source).filter((hazard) => isStray(source, hazard));
	if (hazards.length === 0) return [];
	const flagged = new Set<number>();
	for (const { 0: flag, index } of source.matchAll(TAG_FLAG))
		for (let offset = index + 2; offset < index + flag.length; offset += 2) flagged.add(offset);
	const runs: Array<Array<UntrustedTextHazard>> = [];
	let end = -1;
	for (const hazard of hazards) {
		if (flagged.has(hazard.offset)) continue;
		if (hazard.offset === end) runs.at(-1)?.push(hazard);
		else runs.push([hazard]);
		end = hazard.offset + hazard.length;
	}
	return runs.map((run) => {
		const offset = run[0]?.offset ?? 0;
		const length = run.reduce((total, hazard) => total + hazard.length, 0);
		return {
			code: INVISIBLE_CHARACTERS_CODE,
			message: messageOf(run),
			range: DiagnosticRange.fromDocument(document, offset, length),
		};
	});
};
