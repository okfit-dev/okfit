import { UntrustedText } from "@effected/kit";
import type { MarkdownDocument } from "@effected/markdown";
import { MarkdownEdit } from "@effected/markdown";
import type { LintDiagnostic, LintRule } from "@effected/markdown-lint";
import { MarkdownLint, PositionMapping } from "@effected/markdown-lint";
import { rules } from "@effected/markdown-lint/rules/all";
import { Option } from "effect";
import { MarkdownCode, coreNamespaceOf } from "../../CoreCode.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import { DiagnosticFix } from "../../DiagnosticFix.js";
import type { MarkdownFile } from "../../Facts.js";
import { lintKeyFor } from "../../LintTable.js";
import type { MarkdownSettings } from "../../MarkdownSettings.js";
import { INVISIBLE_CHARACTERS_CODE, invisibleCharacterFindings } from "./invisibleCharacters.js";

/** One rule of the kit under the code okfit reports it with. */
interface Coded {
	readonly rule: LintRule;
	readonly code: MarkdownCode;
	/** The rule's name in its code and in `[markdown.rules.<alias>]`: its first name that a code can spell. */
	readonly alias: string;
}

const CODED: ReadonlyArray<Coded> = rules.map((rule) => {
	const alias = rule.names.find((name) => coreNamespaceOf(`markdown/${name}`) !== undefined);
	if (alias === undefined) throw new Error(`The markdown rule ${rule.name} has no name a code can spell`);
	return { rule, code: MarkdownCode.make(`markdown/${alias}`), alias };
});

/** Every name of a built-in rule: the kit's, aliases included, and okfit's own. A project's own rule may take none. */
export const BUILTIN_RULE_NAMES: ReadonlyArray<string> = [
	...rules.flatMap(({ names }) => names),
	INVISIBLE_CHARACTERS_CODE.slice("markdown/".length),
];

/**
 * One markdown rule okfit has: a rule of markdownlint, or okfit's own.
 *
 * @public
 */
export interface MarkdownRule {
	/** The code its findings carry: `markdown/line-length`. */
	readonly code: MarkdownCode;
	/** Its key in `[lint.markdown]`: `line_length`. */
	readonly key: string;
	/** Markdownlint's own name for it, `MD013`; `null` for a rule of okfit's own. */
	readonly name: string | null;
	/** What it asks, in a few words. */
	readonly description: string;
}

/** Every rule, in the order of {@link MARKDOWN_CODES}. */
export const MARKDOWN_RULE_LIST: ReadonlyArray<MarkdownRule> = [
	...CODED.map(({ rule, code, alias }) => ({
		code,
		key: lintKeyFor(alias),
		name: rule.name,
		description: rule.description,
	})),
	{
		code: INVISIBLE_CHARACTERS_CODE,
		key: "no_invisible_characters",
		name: null,
		description: "No invisible or look-alike characters",
	},
];

/** The `group` of every fix a markdown rule offers. */
export const MARKDOWN_FIX_GROUP = "markdown";

/**
 * The rules whose fix changes how a document is written and not what it says, unless its edit reaches what
 * {@link isSafeIn} keeps. Every other rule's fix is a suggestion, a rule the kit adds later included:
 *
 * - It deletes or rewrites text: MD011, MD018, MD020, MD026, MD037, MD044, MD051, MD053, MD054.
 * - It changes code: MD014, MD038.
 * - It moves, renumbers or remarks a list item, which can take what is under it out of the list, make code of it or join
 *   two lists: MD004, MD005, MD007, MD029, MD030.
 * - It swaps emphasis markers, which can join another beside them (`_*a*_` becomes `**a**`): MD049, MD050.
 */
const SAFE_RULES: ReadonlySet<string> = new Set([
	"MD009",
	"MD010",
	"MD012",
	"MD019",
	"MD021",
	"MD022",
	"MD023",
	"MD027",
	"MD031",
	"MD032",
	"MD034",
	"MD039",
	"MD047",
	"MD058",
	"MD060",
]);

/** The nodes in which white space counts: code, HTML (which may be a `pre`) and a hard line break. */
const isVerbatim = ({ type }: { readonly type: string }): boolean =>
	type === "code" || type === "inlineCode" || type === "html" || type === "break";

/** The first character of a line that is no part of its indentation, block quote marks or list markers. */
const PAST_PREFIX = /[^\s>*+\-\d.)]/;

/** Whether the fix `edit` of a rule is safe in `document`. */
const isSafeIn = (document: MarkdownDocument, mapping: PositionMapping) => {
	// No two of them overlap, so they are in order of their ends too.
	const verbatim = document
		.findAll(isVerbatim)
		.map(({ position }) => [position.start.offset, position.end.offset] as const)
		.sort((a, b) => a[0] - b[0]);
	const isInside = (offset: number): boolean => {
		let low = 0;
		let high = verbatim.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if ((verbatim[middle]?.[1] ?? 0) > offset) high = middle;
			else low = middle + 1;
		}
		return (verbatim[low]?.[0] ?? offset) < offset;
	};
	const prefixes = new Map<number, number>();
	const isPastPrefix = (offset: number): boolean => {
		const line = mapping.lineNumber(offset);
		let prefix = prefixes.get(line);
		if (prefix === undefined) {
			const found = mapping.lineText(line).search(PAST_PREFIX);
			prefix = mapping.lineStart(line) + (found < 0 ? Number.POSITIVE_INFINITY : found);
			prefixes.set(line, prefix);
		}
		return offset > prefix;
	};
	return (rule: LintRule, { offset, length }: MarkdownEdit): boolean =>
		SAFE_RULES.has(rule.name) &&
		!isInside(offset) &&
		!isInside(offset + length) &&
		// A tab before the text of a line decides what the line belongs to.
		(rule.name !== "MD010" || isPastPrefix(offset));
};

/** The node whose two markers each of these rules reports apart, with the edit of that one marker. */
const PAIRED_RULES: ReadonlyMap<string, "emphasis" | "strong"> = new Map([
	["MD049", "emphasis"],
	["MD050", "strong"],
]);

/** The offsets of the two markers, each `length` long, of every node of `type`, by the offset of either. */
const markersOf = (document: MarkdownDocument, type: "emphasis" | "strong", length: number) =>
	new Map(
		document.findAll(type).flatMap(({ position }) => {
			const both = [position.start.offset, position.end.offset - length] as const;
			return both.map((offset) => [offset, both] as const);
		}),
	);

/**
 * The edits of a fix, by rule: the kit's own and, for a marker of a pair, the same at the other end, since one alone ends
 * the emphasis.
 */
const editsIn = (document: MarkdownDocument) => {
	const markers = new Map<string, ReturnType<typeof markersOf>>();
	return ({ name }: LintRule, edit: MarkdownEdit): ReadonlyArray<MarkdownEdit> => {
		const type = PAIRED_RULES.get(name);
		if (type === undefined) return [edit];
		const held = markers.get(name) ?? markersOf(document, type, edit.length);
		markers.set(name, held);
		return (held.get(edit.offset) ?? [edit.offset]).map((offset) => MarkdownEdit.make({ ...edit, offset }));
	};
};

const RULE_NAMES: ReadonlyMap<string, string> = new Map(CODED.map(({ rule, code }) => [code, rule.name] as const));

/** The name of the kit's rule behind `code` (`MD009`), which its fixes are ordered by; the code itself when it has none. */
export const ruleNameOf = (code: string): string => RULE_NAMES.get(code) ?? code;

/** The codes of the markdown rules: one per rule of `@effected/markdown-lint`, in markdownlint's order, then okfit's own. */
export const MARKDOWN_CODES: ReadonlyArray<MarkdownCode> = [
	...CODED.map(({ code }) => code),
	INVISIBLE_CHARACTERS_CODE,
];

/**
 * A rule's settings as the kit reads them, always a table, so the rule is on. `enabled` and `severity` in one are
 * markdownlint's own level of the rule; okfit has one owner of a level, `[lint.markdown]`, so they are left out.
 */
const settingsOf = (settings: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> =>
	Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => key !== "enabled" && key !== "severity"));

/**
 * The text markdownlint prints after a rule's names, then the names its code does not show, so `MD013` can be searched.
 * It quotes the document, so it is made one plain line: no escape sequence or hidden character of a file reaches a front end.
 * Its spaces are kept, since some rules are about them.
 */
const messageOf = ({ rule, alias }: Coded, { detail, context }: LintDiagnostic): string => {
	const others = rule.names.filter((name) => name !== alias);
	return UntrustedText.line(
		[
			rule.description,
			...Option.match(detail, { onNone: () => [], onSome: (text) => [`[${text}]`] }),
			...Option.match(context, { onNone: () => [], onSome: (text) => [`[Context: "${text}"]`] }),
			...(others.length === 0 ? [] : [`(${others.join(", ")})`]),
		].join(" "),
		{ limit: Number.POSITIVE_INFINITY, whitespace: "preserve" },
	);
};

interface Finding {
	readonly code: MarkdownCode;
	readonly message: string;
	readonly range: DiagnosticRange;
	readonly fix?: DiagnosticFix;
}

/** The findings of the markdown rules over one file: the kit's, then okfit's own. */
export const markdownFindings = (
	file: string,
	markdown: MarkdownFile | undefined,
	settings: MarkdownSettings,
	off: ReadonlySet<string>,
): ReadonlyArray<Finding> => {
	const document = markdown?.document;
	if (document === undefined) return [];
	return [
		...kitFindings(file, document, settings, off),
		...(off.has(INVISIBLE_CHARACTERS_CODE) ? [] : invisibleCharacterFindings(document)),
	];
};

/** A finding of a project's own rule: one about the rule itself is about no place in the text. */
type CustomFinding = Omit<Finding, "range"> & { readonly range?: DiagnosticRange };

/**
 * The findings of a project's own rules over one file. Each rule runs by itself, since the kit lets what a rule throws
 * through: a rule that throws, or gives what cannot be placed in the text, is one finding under its code, and the others go on.
 */
export const customFindings = (
	file: string,
	markdown: MarkdownFile | undefined,
	settings: MarkdownSettings,
	off: ReadonlySet<string>,
	custom: ReadonlyArray<Coded>,
	describe: (error: unknown) => string,
): ReadonlyArray<CustomFinding> => {
	const document = markdown?.document;
	if (document === undefined) return [];
	return custom.flatMap((coded): ReadonlyArray<CustomFinding> => {
		if (off.has(coded.code)) return [];
		try {
			return kitFindings(file, document, settings, off, [coded]);
		} catch (error) {
			return [
				{ code: coded.code, message: `the rule failed on this file, so it did not judge it: ${describe(error)}` },
			];
		}
	});
};

/** The findings of the kit's rules, in its order: rule by rule, then as each rule gave them. */
const kitFindings = (
	file: string,
	document: MarkdownDocument,
	settings: MarkdownSettings,
	off: ReadonlySet<string>,
	from: ReadonlyArray<Coded> = CODED,
): ReadonlyArray<Finding> => {
	const on = from.filter(({ code }) => !off.has(code));
	if (on.length === 0) return [];
	const found = MarkdownLint.lintDocument(
		document,
		// Only these rules are given, so no comment in the file can switch on one that is off.
		on.map(({ rule }) => rule),
		{
			name: file,
			config: Object.fromEntries(on.map(({ rule, alias }) => [rule.name, settingsOf(settings.get(alias))])),
		},
	);
	if (found.length === 0) return [];
	const byRule = new Map(on.map((coded) => [coded.rule.name, coded] as const));
	const mapping = PositionMapping.fromDocument(document);
	const editsOf = editsIn(document);
	const isSafe = isSafeIn(document, mapping);
	// The kit counts the columns of the first line from after a byte order mark; an offset is into the text with it.
	const mark = document.source.charCodeAt(0) === 0xfeff ? 1 : 0;
	return found.flatMap((finding) => {
		const coded = byRule.get(finding.ruleNames[0]);
		if (coded === undefined) return [];
		const { lineNumber } = finding;
		const start = mapping.lineStart(lineNumber) + (lineNumber === 1 ? mark : 0);
		const lineEnd = mapping.lineStart(lineNumber) + mapping.lineText(lineNumber).length;
		const [column, length] = Option.getOrElse(finding.range, () => [finding.column, undefined] as const);
		const offset = start + column - 1;
		return [
			{
				code: coded.code,
				message: messageOf(coded, finding),
				range: DiagnosticRange.fromDocument(document, offset, length ?? lineEnd - offset),
				...Option.match(finding.edit, {
					onNone: () => ({}),
					onSome: (edit) => ({
						fix: DiagnosticFix.make({
							title: `Fix ${coded.code}`,
							edits: editsOf(coded.rule, edit),
							safe: isSafe(coded.rule, edit),
							group: MARKDOWN_FIX_GROUP,
						}),
					}),
				}),
			},
		];
	});
};
