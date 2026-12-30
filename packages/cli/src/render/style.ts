import type {
	StyleEnvelope,
	StyleExamples,
	StyleGroupInfo,
	StyleReference,
	StyleRuleInfo,
	StyleWordInfo,
} from "@okfit/engine";
import { countOf, oneLine } from "./text.js";

const reference = ({ id, title }: StyleReference): string => `${id}  ${title}`;

const references = (label: string, of: ReadonlyArray<StyleReference>): ReadonlyArray<string> =>
	of.length === 0 ? [] : [`${label}: ${of.map(reference).join(", ")}`];

/** Why there is no style to show, and which ones could be. */
const noStyleLines = ({ selected, styles }: StyleEnvelope): ReadonlyArray<string> => [
	selected === null
		? "no writing style is selected"
		: `the selected style "${selected}" cannot be used; okfit validate says why`,
	styles.length === 0
		? "no plugin of this bundle has a style"
		: `select one with style = "<style>" under [bundle]: ${styles.join(", ")}`,
];

const groupLines = (group: StyleGroupInfo): ReadonlyArray<string> => [
	`${reference(group)}${group.description === null ? "" : `: ${group.description}`}`,
	...group.rules.map((rule) => `  ${reference(rule)}`),
];

const overviewLines = ({ style, overview }: StyleEnvelope): ReadonlyArray<string> => {
	if (style === null || overview === undefined) return [];
	const { groups, rules } = overview;
	return [
		`style: ${style.name}${style.description === null ? "" : `  ${style.description}`}`,
		...groups.flatMap((group) => ["", ...groupLines(group)]),
		...(rules.length === 0
			? []
			: ["", groups.length === 0 ? "rules:" : "rules of no group:", ...rules.map((rule) => `  ${reference(rule)}`)]),
	];
};

/** What a word rule asks for in place of a spelling. */
const asksFor = (word: string): string => (word === "" ? "omit it" : `write "${word}"`);

const checkLines = (check: StyleRuleInfo["check"]): ReadonlyArray<string> => {
	if (check === null) return ["checks: nothing, this rule only advises"];
	if (check.kind === "sentence-length") return [`checks: a sentence has at most ${countOf(check.max_words, "word")}`];
	if (check.kind === "paragraph-length") {
		return [`checks: a paragraph has at most ${countOf(check.max_sentences, "sentence")}`];
	}
	const about =
		check.kind === "pattern"
			? "each match of a pattern"
			: [
					asksFor(check.word),
					check.part === null ? "" : ` (${check.part})`,
					check.meaning === null ? "" : `: ${check.meaning}`,
					check.exact_case ? ", in this letter case only" : "",
				].join("");
	const replaces = check.kind === "word" ? check.replaces : [];
	return [
		`checks: ${about}`,
		...replaces.map(({ text, mode }) => `  "${text}": ${mode === "report" ? "reported" : "advice, not reported"}`),
		...check.patterns.map(({ pattern, say }) => `  ${pattern}: ${say}`),
		...(check.except.length === 0 ? [] : [`  correct: ${check.except.map((phrase) => `"${phrase}"`).join(", ")}`]),
	];
};

const ruleLines = (rule: StyleRuleInfo): ReadonlyArray<string> => [
	reference(rule),
	`guidance: ${rule.guidance}`,
	...(rule.why === null ? [] : [`why: ${rule.why}`]),
	...references("group", rule.group === null ? [] : [rule.group]),
	`level: ${rule.level}`,
	...checkLines(rule.check),
	...(rule.examples.length === 0 ? [] : ["examples:"]),
	...rule.examples.flatMap(({ bad, good, note }) => [
		`  bad:  ${bad}`,
		`  good: ${good}`,
		...(note === null ? [] : [`  note: ${note}`]),
	]),
	...references("related", rule.related),
	...references("contrasts", rule.contrasts),
	...(rule.styles.length === 0 ? [] : [`styles: ${rule.styles.join(", ")}`]),
	`the bundle's style ${rule.in_style ? "includes it" : "does not include it"}`,
];

const wordLines = ({ hits, note }: StyleWordInfo): ReadonlyArray<string> => [
	...hits.flatMap(({ text, use, mode, rule }) => {
		const word = rule.check?.kind === "word" ? rule.check.word : "";
		const says =
			use === "preferred" ? "the word to write" : `${asksFor(word)}${mode === "advise" ? ", as advice" : ""}`;
		return [
			`"${text}": ${says} (${rule.id})`,
			`  ${rule.guidance}`,
			...(rule.in_style ? [] : ["  the bundle's style does not include this rule"]),
		];
	}),
	...(note === null ? [] : [note]),
];

/**
 * What `okfit style` prints for a person: the rule and the group of a name, the rules that know a word, or the bundle's style
 * with its groups and rules. Each text a plugin wrote is one line.
 *
 * @internal
 */
export const humanStyle = (envelope: StyleEnvelope): ReadonlyArray<string> => {
	const { rule, group, word } = envelope;
	const lines =
		word !== undefined
			? wordLines(word)
			: rule !== undefined || group !== undefined
				? [...(rule === undefined ? [] : ruleLines(rule)), ...(group === undefined ? [] : groupLines(group))]
				: envelope.style === null
					? noStyleLines(envelope)
					: overviewLines(envelope);
	return lines.map(oneLine);
};

/**
 * What `okfit style --check` prints: each example that is wrong, with its rule, each rule with none, and how many there were.
 *
 * @internal
 */
export const humanExamples = ({ rules, failures, without }: StyleExamples): ReadonlyArray<string> =>
	[
		...failures.map(({ rule, example, kind, text, found }) =>
			kind === "bad"
				? `${rule}: example ${example}, bad: no finding in: ${text}`
				: `${rule}: example ${example}, good: a finding in: ${text} (${found.join("; ")})`,
		),
		...without.map((id) => `note: ${id} has no example`),
		`${countOf(rules, "rule")} with examples, ${countOf(failures.length, "failure")}`,
	].map(oneLine);
