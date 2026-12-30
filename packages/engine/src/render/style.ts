import { UntrustedText } from "@effected/kit";
import { EditDistance } from "@effected/source";
import type {
	OkfitConfig,
	ResolvedStyle,
	ResolvedStyleRule,
	StyleBook,
	StyleCheckData,
	StyleRuleEntry,
} from "@okfit/core";
import { Bundle, Prose, Style, StyleLevel } from "@okfit/core";
import { Graph as EffectGraph, Result, Schema } from "effect";
import { StyleNameError } from "../errors.js";
import type { Composition } from "../plugins/compose.js";
import { NOTHING_COMPOSED } from "../plugins/compose.js";
import { UNTRUSTED_LINE_CAP, untrustedLine } from "./plainLine.js";

/** A rule or a group by its id, with its title. @public */
export const StyleReference = Schema.Struct({ id: Schema.String, title: Schema.String });
/** @public */
export type StyleReference = typeof StyleReference.Type;

/**
 * What a rule looks for. A pattern is a regular expression as text, `/source/flags`, with a hidden character written as a
 * marker. Of a `word` check, an empty `word` says to omit what it replaces, and a spelling whose `mode` is `advise` is never
 * reported.
 *
 * @public
 */
export const StyleRuleCheck = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("sentence-length"), max_words: Schema.Int }),
	Schema.Struct({ kind: Schema.Literal("paragraph-length"), max_sentences: Schema.Int }),
	Schema.Struct({
		kind: Schema.Literal("word"),
		word: Schema.String,
		part: Schema.NullOr(Schema.String),
		meaning: Schema.NullOr(Schema.String),
		exact_case: Schema.Boolean,
		replaces: Schema.Array(Schema.Struct({ text: Schema.String, mode: Schema.Literals(["report", "advise"]) })),
		except: Schema.Array(Schema.String),
		patterns: Schema.Array(Schema.Struct({ pattern: Schema.String, say: Schema.String })),
	}),
	Schema.Struct({
		kind: Schema.Literal("pattern"),
		except: Schema.Array(Schema.String),
		patterns: Schema.Array(Schema.Struct({ pattern: Schema.String, say: Schema.String })),
	}),
]);
/** @public */
export type StyleRuleCheck = typeof StyleRuleCheck.Type;

/**
 * One rule in full. When the bundle's style has it (`in_style`), the values are those the style gives it, else its plugin's
 * own. `check` is `null` for a rule that only advises, and `styles` are the styles that have the rule.
 *
 * @public
 */
export const StyleRuleInfo = Schema.Struct({
	...StyleReference.fields,
	guidance: Schema.String,
	why: Schema.NullOr(Schema.String),
	group: Schema.NullOr(StyleReference),
	level: StyleLevel,
	check: Schema.NullOr(StyleRuleCheck),
	examples: Schema.Array(
		Schema.Struct({ bad: Schema.String, good: Schema.String, note: Schema.NullOr(Schema.String) }),
	),
	related: Schema.Array(StyleReference),
	contrasts: Schema.Array(StyleReference),
	styles: Schema.Array(Schema.String),
	in_style: Schema.Boolean,
});
/** @public */
export type StyleRuleInfo = typeof StyleRuleInfo.Type;

/** A group with its rules. @public */
export const StyleGroupInfo = Schema.Struct({
	...StyleReference.fields,
	description: Schema.NullOr(Schema.String),
	rules: Schema.Array(StyleReference),
});
/** @public */
export type StyleGroupInfo = typeof StyleGroupInfo.Type;

/**
 * What the rules say of one word or phrase: each that prefers it or replaces it, those of the bundle's style first. `mode` is
 * `null` for a preferred word, and `note` is a sentence when no rule names the text.
 *
 * @public
 */
export const StyleWordInfo = Schema.Struct({
	text: Schema.String,
	hits: Schema.Array(
		Schema.Struct({
			text: Schema.String,
			use: Schema.Literals(["preferred", "replaced"]),
			mode: Schema.NullOr(Schema.Literals(["report", "advise"])),
			rule: StyleRuleInfo,
		}),
	),
	note: Schema.NullOr(Schema.String),
});
/** @public */
export type StyleWordInfo = typeof StyleWordInfo.Type;

/**
 * How the examples of the rules came out: how many rules had some, each example that is wrong (a `bad` one its own rule finds
 * nothing in, a `good` one it does), counted from 1, and the rules that report something and have no example.
 *
 * @public
 */
export const StyleExamples = Schema.Struct({
	rules: Schema.Int,
	failures: Schema.Array(
		Schema.Struct({
			rule: Schema.String,
			example: Schema.Int,
			kind: Schema.Literals(["bad", "good"]),
			text: Schema.String,
			found: Schema.Array(Schema.String),
		}),
	),
	without: Schema.Array(Schema.String),
});
/** @public */
export type StyleExamples = typeof StyleExamples.Type;

/**
 * What the writing-style rules of a bundle answer: `okfit style --format json`'s envelope, and what the MCP tool
 * `find_style_rules` says. `selected` is the style the config names, `style` that style when it can be used, and `styles`
 * every one that can be selected. Of the other keys only those asked for are there: `overview` when nothing was, `rule` and
 * `group` for a name, `word` for a word, and `examples` for a check of the examples. Every text is a plugin's own, cleaned to
 * one plain line.
 *
 * @public
 */
export const StyleEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	selected: Schema.NullOr(Schema.String),
	style: Schema.NullOr(Schema.Struct({ name: Schema.String, description: Schema.NullOr(Schema.String) })),
	styles: Schema.Array(Schema.String),
	overview: Schema.optionalKey(
		Schema.Struct({
			groups: Schema.Array(StyleGroupInfo),
			/** The rules of no group. */
			rules: Schema.Array(StyleReference),
		}),
	),
	rule: Schema.optionalKey(StyleRuleInfo),
	group: Schema.optionalKey(StyleGroupInfo),
	word: Schema.optionalKey(StyleWordInfo),
	examples: Schema.optionalKey(StyleExamples),
});
/** @public */
export type StyleEnvelope = typeof StyleEnvelope.Type;

/**
 * What is asked of {@link styleEnvelope}: a rule or a group by `name` (its id, or its bare name), a `word`, or nothing for the
 * whole style. `check` runs the examples of the named rules, or of every rule of the style.
 *
 * @public
 */
export interface StyleQuery {
	readonly name?: string | undefined;
	readonly word?: string | undefined;
	readonly check?: boolean | undefined;
}

/** A long text of a plugin: guidance is what a writer came for, so it may be longer than {@link untrustedLine} lets one be. */
const GUIDANCE_CAP = 2000;
const guidanceLine = (text: string): string => UntrustedText.line(text, { limit: GUIDANCE_CAP });

/** A word to write or to look for: its own white space kept, no hidden character. */
const wordLine = (text: string): string =>
	UntrustedText.line(text, { limit: UNTRUSTED_LINE_CAP, whitespace: "preserve" });

const orNull = <A, B>(value: A | undefined, map: (value: A) => B): B | null =>
	value === undefined ? null : map(value);

const byId = (a: { readonly id: string }, b: { readonly id: string }): number =>
	a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

const referenceTo = ({ id, title }: StyleReference): StyleReference => ({
	id: UntrustedText.verbatim(id),
	title: untrustedLine(title),
});

interface Grouped {
	readonly id: string;
	readonly title: string;
	readonly rules: ReadonlyArray<ResolvedStyleRule>;
}

/**
 * `rules` by their groups, a group by its id, and those of no group.
 *
 * @internal
 */
export const byGroup = (
	book: StyleBook,
	rules: ReadonlyArray<ResolvedStyleRule>,
): {
	readonly groups: ReadonlyArray<Grouped & { readonly description?: string }>;
	readonly rest: ReadonlyArray<ResolvedStyleRule>;
} => {
	const groups = [...new Set(rules.flatMap(({ group }) => group ?? []))].flatMap((id) => {
		const entry = book.group(id);
		return entry === undefined ? [] : [{ ...entry, rules: rules.filter(({ group }) => group === id) }];
	});
	const grouped = new Set(groups.flatMap((group) => group.rules));
	return { groups: groups.sort(byId), rest: rules.filter((rule) => !grouped.has(rule)) };
};

/**
 * What a writer needs before the first sentence: the smallest limit of each kind the style has, one plain line each with the
 * id of its rule.
 *
 * @internal
 */
export const limitLines = ({ rules }: ResolvedStyle): ReadonlyArray<string> => {
	const line = (kind: "sentence-length" | "paragraph-length", says: (limit: number) => string): ReadonlyArray<string> =>
		rules
			.flatMap(({ id, check }) => {
				if (check?.kind !== kind) return [];
				return [{ id, limit: check.kind === "sentence-length" ? check.max_words : check.max_sentences }];
			})
			.sort((a, b) => a.limit - b.limit)
			.slice(0, 1)
			.map(({ id, limit }) => untrustedLine(`${says(limit)} (${id}).`));
	return [
		...line("sentence-length", (limit) => `Keep a sentence to at most ${limit} words`),
		...line("paragraph-length", (limit) => `Keep a paragraph to at most ${limit} sentences`),
	];
};

const checkInfo = (check: StyleCheckData): StyleRuleCheck => {
	if (check.kind === "sentence-length" || check.kind === "paragraph-length") return check;
	const except = (check.except ?? []).map(wordLine);
	const patterns = (check.patterns ?? []).map(({ find, say }) => ({
		pattern: UntrustedText.line(`/${find.source}/${find.flags}`, {
			limit: UNTRUSTED_LINE_CAP,
			whitespace: "preserve",
			invisible: "reveal",
		}),
		say: untrustedLine(say),
	}));
	return check.kind === "pattern"
		? { kind: check.kind, except, patterns }
		: {
				kind: check.kind,
				word: wordLine(check.word),
				part: orNull(check.part, untrustedLine),
				meaning: orNull(check.meaning, untrustedLine),
				exact_case: check.exact_case === true,
				replaces: Object.entries(check.replaces).map(([text, mode]) => ({ text: wordLine(text), mode })),
				except,
				patterns,
			};
};

/** The id of every rule and every group of `book`, sorted. */
const namesOf = ({ graph }: StyleBook): ReadonlyArray<string> => [
	...new Set(
		[...EffectGraph.values(EffectGraph.nodes(graph))]
			.flatMap((node) => (node.kind === "rule" || node.kind === "group" ? [node.id] : []))
			.sort(),
	),
];

const localName = (id: string): string => id.slice(id.indexOf("/") + 1);

/** The id `name` names: itself, or the one that has it as its bare name, in `style` before anywhere else. */
const idOf = (
	book: StyleBook,
	style: ResolvedStyle | undefined,
	name: string,
): Result.Result<string, StyleNameError> => {
	const names = namesOf(book);
	const refuse = (reason: StyleNameError["reason"], candidates: ReadonlyArray<string>) =>
		Result.fail(new StyleNameError({ name, reason, candidates: candidates.map(UntrustedText.verbatim) }));
	if (names.includes(name)) return Result.succeed(name);
	const wanted = localName(name);
	if (wanted === "") return refuse("unknown", []);
	if (!name.includes("/")) {
		const own = new Set((style?.rules ?? []).flatMap(({ id, group }) => (group === undefined ? [id] : [id, group])));
		const all = names.filter((id) => localName(id) === name);
		const inStyle = all.filter((id) => own.has(id));
		const [first, ...more] = inStyle.length > 0 ? inStyle : all;
		if (first !== undefined) return more.length === 0 ? Result.succeed(first) : refuse("ambiguous", [first, ...more]);
	}
	const near = new Set(
		EditDistance.suggest(wanted, names.map(localName), {
			maxDistance: Math.max(2, Math.floor(wanted.length / 3)),
		}),
	);
	return refuse(
		"unknown",
		names.filter((id) => near.has(localName(id))),
	);
};

/** What `rule` finds in `text`, by the checkers of every kind of rule, with no other rule there to cover the same text. */
const foundBy = (rule: ResolvedStyleRule, text: string): ReadonlyArray<string> => {
	const { concept } = Bundle.parseFile("example.md", `---\ntype: Example\n---\n\n${text}\n`);
	if (concept === undefined) return [];
	const prose = Prose.of(concept.document);
	const alone: ResolvedStyle = { name: rule.id, description: undefined, rules: [rule] };
	return [Style.sentenceLength, Style.paragraphLength, Style.avoid].flatMap((find) =>
		find(prose, alone).map(({ message }) => untrustedLine(message)),
	);
};

const examplesOf = (rules: ReadonlyArray<ResolvedStyleRule>): StyleExamples => {
	const reporting = rules.filter(
		(rule) => Object.keys(Style.levels({ name: rule.id, description: undefined, rules: [rule] })).length > 0,
	);
	const hasExample = ({ examples = [] }: ResolvedStyleRule): boolean => examples.length > 0;
	const checked = reporting.filter(hasExample);
	return {
		rules: checked.length,
		failures: checked.flatMap((rule) =>
			(rule.examples ?? []).flatMap((example, index) =>
				(["bad", "good"] as const).flatMap((kind) => {
					const found = foundBy(rule, example[kind]);
					return found.length > 0 === (kind === "bad")
						? []
						: [
								{
									rule: UntrustedText.verbatim(rule.id),
									example: index + 1,
									kind,
									text: untrustedLine(example[kind]),
									found,
								},
							];
				}),
			),
		),
		without: reporting.filter((rule) => !hasExample(rule)).map(({ id }) => UntrustedText.verbatim(id)),
	};
};

/**
 * What the writing-style rules of one bundle say to `query`, or why its `name` names none of them. Pure: `composition` holds the
 * rules of every plugin of the bundle, and `config` selects the style.
 *
 * @public
 */
export const styleEnvelope = (
	bundle: { readonly config: OkfitConfig; readonly composition?: Composition | undefined },
	query: StyleQuery,
): Result.Result<StyleEnvelope, StyleNameError> => {
	const { styles: book } = bundle.composition ?? NOTHING_COMPOSED;
	const selected = bundle.config.bundle?.style ?? "none";
	const style = Style.resolve(book, bundle.config.bundle);
	const inStyle = new Map((style?.rules ?? []).map((rule) => [rule.id, rule]));

	/** The rule `id` as the bundle's style has it, or else as its plugin wrote it. */
	const ruleOf = (id: string): StyleRuleEntry | undefined => {
		const entry = book.rule(id);
		return entry === undefined ? undefined : { ...entry, ...inStyle.get(id) };
	};
	const references = (ids: ReadonlyArray<string>): ReadonlyArray<StyleReference> =>
		ids.flatMap((id) => ruleOf(id) ?? []).map(referenceTo);
	const ruleInfo = (rule: StyleRuleEntry): StyleRuleInfo => ({
		...referenceTo(rule),
		guidance: guidanceLine(rule.guidance),
		why: orNull(rule.why, guidanceLine),
		group: orNull(rule.group === undefined ? undefined : book.group(rule.group), referenceTo),
		level: rule.level,
		check: orNull(rule.check, checkInfo),
		examples: (rule.examples ?? []).map(({ bad, good, note }) => ({
			bad: untrustedLine(bad),
			good: untrustedLine(good),
			note: orNull(note, untrustedLine),
		})),
		related: references(rule.related),
		contrasts: references(rule.contrasts),
		styles: rule.styles.map(UntrustedText.verbatim),
		in_style: inStyle.has(rule.id),
	});
	const groupInfo = (group: Grouped & { readonly description?: string }): StyleGroupInfo => ({
		...referenceTo(group),
		description: orNull(group.description, untrustedLine),
		rules: group.rules.map(referenceTo),
	});
	/** The group `id` with its rules, a rule the style moved in or out where the style has it. */
	const groupOf = (id: string) => {
		const entry = book.group(id);
		if (entry === undefined) return undefined;
		const ids = new Set([...entry.rules, ...inStyle.keys()]);
		return {
			...entry,
			rules: [...ids]
				.flatMap((one) => ruleOf(one) ?? [])
				.filter((rule) => rule.group === id)
				.sort(byId),
		};
	};
	const wordInfo = (text: string): StyleWordInfo => {
		const hits = [
			...(style === undefined ? [] : Style.words(style, text)),
			...book.words(text).filter(({ rule }) => !inStyle.has(rule)),
		].flatMap((hit) => {
			const rule = ruleOf(hit.rule);
			return rule === undefined
				? []
				: [
						{
							text: wordLine(hit.text),
							use: hit.use,
							mode: hit.use === "replaced" ? hit.mode : null,
							rule: ruleInfo(rule),
						},
					];
		});
		const shown = untrustedLine(text);
		return {
			text: shown,
			hits,
			note: hits.length === 0 ? `No rule names "${shown}", so it may be used.` : null,
		};
	};

	const base = {
		schema: 1 as const,
		selected: selected === "none" ? null : UntrustedText.verbatim(selected),
		style:
			style === undefined
				? null
				: { name: UntrustedText.verbatim(style.name), description: orNull(style.description, untrustedLine) },
		styles: book.styles.filter((id) => book.state(id) === "sound").map(UntrustedText.verbatim),
	};
	if (query.word !== undefined) return Result.succeed({ ...base, word: wordInfo(query.word) });
	if (query.name === undefined) {
		if (style === undefined) return Result.succeed(base);
		if (query.check === true) return Result.succeed({ ...base, examples: examplesOf(style.rules) });
		const { groups, rest } = byGroup(book, style.rules);
		return Result.succeed({ ...base, overview: { groups: groups.map(groupInfo), rules: rest.map(referenceTo) } });
	}
	return Result.map(idOf(book, style, query.name), (id) => {
		const rule = ruleOf(id);
		const group = groupOf(id);
		return {
			...base,
			...(rule === undefined ? {} : { rule: ruleInfo(rule) }),
			...(group === undefined ? {} : { group: groupInfo(group) }),
			...(query.check === true ? { examples: examplesOf(rule === undefined ? (group?.rules ?? []) : [rule]) } : {}),
		};
	});
};
