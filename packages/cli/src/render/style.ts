import type { StyleEnvelope, StyleGroupInfo, StyleReference, StyleRuleInfo, StyleWordInfo } from "@okfit/engine";
import { countOf, oneLine } from "./text.js";

const reference = ({ id, title }: StyleReference): string => `${id}  ${title}`;

const references = (label: string, of: ReadonlyArray<StyleReference>): ReadonlyArray<string> =>
	of.length === 0 ? [] : [`${label}: ${of.map(reference).join(", ")}`];

/** Why there is no style to show, and which ones could be. */
const noStyleLines = ({ selected, styles }: StyleEnvelope): ReadonlyArray<string> => [
	...(selected === null ? ["no writing style is selected"] : []),
	styles.length === 0
		? "no plugin of this bundle has a style"
		: `select one with style = "<style>" under [bundle]: ${styles.join(", ")}`,
];

/** A group with its rules, and which of them the bundle's style, when it has one, is without. */
const groupLines = (group: StyleGroupInfo, { style }: StyleEnvelope): ReadonlyArray<string> => [
	`${reference(group)}${group.description === null ? "" : `: ${group.description}`}`,
	...group.rules.map(
		(rule) => `  ${reference(rule)}${rule.in_style || style === null ? "" : " (not in the bundle's style)"}`,
	),
];

const overviewLines = (envelope: StyleEnvelope): ReadonlyArray<string> => {
	const { style, overview } = envelope;
	if (style === null || overview === undefined) return [];
	const { groups, rules } = overview;
	return [
		`style: ${style.name}${style.description === null ? "" : `  ${style.description}`}`,
		...groups.flatMap((group) => ["", ...groupLines(group, envelope)]),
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
	...(rule.level === null ? [] : [`level: ${rule.level}`]),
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

/** What one rule says of the word: each finding, or how it knows the word. */
const hitLines = ({ text, use, mode, findings, rule }: StyleWordInfo["hits"][number]): ReadonlyArray<string> => {
	if (use === "found") return findings;
	if (use === "mentioned") return [`"${text}": in what this rule looks for: ${rule.title} (${rule.id})`];
	const word = rule.check?.kind === "word" ? rule.check.word : "";
	const says = use === "preferred" ? "the word to write" : `${asksFor(word)}${mode === "advise" ? ", as advice" : ""}`;
	return [`"${text}": ${says} (${rule.id})`];
};

const wordLines = ({ hits, note }: StyleWordInfo): ReadonlyArray<string> => [
	...hits.flatMap((hit) => {
		const { rule } = hit;
		const { part, meaning } = rule.check?.kind === "word" ? rule.check : { part: null, meaning: null };
		const sense = [part, meaning].filter((one) => one !== null).join(": ");
		return [
			...hitLines(hit),
			...(sense === "" ? [] : [`  ${sense}`]),
			`  ${rule.guidance}`,
			...(rule.in_style ? [] : ["  the bundle's style does not include this rule"]),
		];
	}),
	...(note === null ? [] : [note]),
];

/** What a name says that is a style's: with the bundle's own style, all that it has. */
const namedStyleLines = (envelope: StyleEnvelope): ReadonlyArray<string> => {
	const { named_style: named, style, selected } = envelope;
	if (named === undefined) return [];
	if (named.selected) {
		const overview = overviewLines(envelope);
		return [
			`${named.name} is a style, the one this bundle selects`,
			...(overview.length === 0 ? [] : ["", ...overview]),
		];
	}
	const about = named.usable
		? named.description === null
			? ""
			: `: ${named.description}`
		: ", but it cannot be used; okfit validate says why";
	return [
		`${named.name} is a style${about}`,
		// A style that cannot be used is in the first line of the answer.
		...(style === null && selected !== null ? [] : [`this bundle selects ${style?.name ?? "no style"}`]),
	];
};

/** What the envelope says of what was asked. */
const answerLines = (envelope: StyleEnvelope): ReadonlyArray<string> => {
	const { rule, group, word, named_style } = envelope;
	if (word !== undefined) return wordLines(word);
	if (rule !== undefined || group !== undefined || named_style !== undefined) {
		return [
			...(rule === undefined ? [] : ruleLines(rule)),
			...(group === undefined ? [] : groupLines(group, envelope)),
			...namedStyleLines(envelope),
		];
	}
	return envelope.style === null ? noStyleLines(envelope) : overviewLines(envelope);
};

/** That the selected style cannot be used, which every answer opens with. */
const noteLines = ({ note }: StyleEnvelope): ReadonlyArray<string> => (note === null ? [] : [note]);

/**
 * What `okfit style` prints for a person: the rule, the group and the style of a name, the rules that know a word, or the
 * bundle's style with its groups and rules. Each text a plugin wrote is one line.
 *
 * @internal
 */
export const humanStyle = (envelope: StyleEnvelope): ReadonlyArray<string> =>
	[...noteLines(envelope), ...answerLines(envelope)].map(oneLine);

/**
 * What `okfit style --check` prints: each example that is wrong, with its rule, each rule with none, why the rule or the group
 * that was named had none to run, and how many there were.
 *
 * @internal
 */
export const humanExamples = (envelope: StyleEnvelope): ReadonlyArray<string> => {
	const { examples, rule, group } = envelope;
	if (examples === undefined) return humanStyle(envelope);
	const { rules, failures, without, advice_only } = examples;
	const unusable = envelope.named_style?.usable === false ? namedStyleLines(envelope) : [];
	// The name is that style's alone, so there was no rule to run and nothing to count.
	if (unusable.length > 0 && rule === undefined && group === undefined) {
		return [...noteLines(envelope), ...unusable].map(oneLine);
	}
	return [
		...noteLines(envelope),
		...unusable,
		...failures.map(({ rule, example, kind, text, found }) =>
			kind === "bad"
				? `${rule}: example ${example}, bad: no finding in: ${text}`
				: `${rule}: example ${example}, good: a finding in: ${text} (${found.join("; ")})`,
		),
		...without.map((id) => `note: ${id} has no example`),
		...(rule === undefined ? [] : advice_only).map((id) => `note: ${id} reports nothing, so its examples were not run`),
		...(rule === undefined && group !== undefined && !group.rules.some(({ in_style }) => in_style)
			? [`note: the bundle's style has no rule of ${group.id}`]
			: []),
		`${countOf(rules, "rule")} with examples, ${countOf(failures.length, "failure")}`,
	].map(oneLine);
};
