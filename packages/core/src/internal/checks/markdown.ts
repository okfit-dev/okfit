import { UntrustedText } from "@effected/kit";
import type { MarkdownDocument } from "@effected/markdown";
import type { LintDiagnostic, LintRule } from "@effected/markdown-lint";
import { MarkdownLint, PositionMapping } from "@effected/markdown-lint";
import { rules } from "@effected/markdown-lint/rules/all";
import { Option } from "effect";
import { MarkdownCode, coreNamespaceOf } from "../../CoreCode.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import { DiagnosticFix } from "../../DiagnosticFix.js";
import type { MarkdownFile } from "../../Facts.js";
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

const BY_RULE: ReadonlyMap<string, Coded> = new Map(CODED.map((coded) => [coded.rule.name, coded] as const));

/** The `group` of every fix a markdown rule offers. */
export const MARKDOWN_FIX_GROUP = "markdown";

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
const messageOf = ({ rule, alias }: Coded, { detail, context }: LintDiagnostic): string =>
	UntrustedText.line(
		[
			rule.description,
			...Option.match(detail, { onNone: () => [], onSome: (text) => [`[${text}]`] }),
			...Option.match(context, { onNone: () => [], onSome: (text) => [`[Context: "${text}"]`] }),
			`(${rule.names.filter((name) => name !== alias).join(", ")})`,
		].join(" "),
		{ limit: Number.POSITIVE_INFINITY, whitespace: "preserve" },
	);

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

/** The findings of the kit's rules, in its order: rule by rule, then as each rule gave them. */
const kitFindings = (
	file: string,
	document: MarkdownDocument,
	settings: MarkdownSettings,
	off: ReadonlySet<string>,
): ReadonlyArray<Finding> => {
	const on = CODED.filter(({ code }) => !off.has(code));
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
	const mapping = PositionMapping.fromDocument(document);
	// The kit counts the columns of the first line from after a byte order mark; an offset is into the text with it.
	const mark = document.source.charCodeAt(0) === 0xfeff ? 1 : 0;
	return found.flatMap((finding) => {
		const coded = BY_RULE.get(finding.ruleNames[0]);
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
							edits: [edit],
							safe: true,
							group: MARKDOWN_FIX_GROUP,
						}),
					}),
				}),
			},
		];
	});
};
