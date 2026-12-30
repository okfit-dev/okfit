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
import { UNTRUSTED_LINE_CAP, plainLine, untrustedLine } from "./plainLine.js";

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
 * own. `check` is `null` for a rule that only advises, `level` is `null` for one that reports nothing, and `styles` are the
 * styles that have the rule.
 *
 * @public
 */
export const StyleRuleInfo = Schema.Struct({
	...StyleReference.fields,
	guidance: Schema.String,
	why: Schema.NullOr(Schema.String),
	group: Schema.NullOr(StyleReference),
	level: Schema.NullOr(StyleLevel),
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

/** A group with its rules, and whether the bundle's style has each. @public */
export const StyleGroupInfo = Schema.Struct({
	...StyleReference.fields,
	description: Schema.NullOr(Schema.String),
	rules: Schema.Array(Schema.Struct({ ...StyleReference.fields, in_style: Schema.Boolean })),
});
/** @public */
export type StyleGroupInfo = typeof StyleGroupInfo.Type;

/**
 * What the rules say of one word or phrase, each rule once and those of the bundle's style first. A rule prefers the text or
 * replaces it; or, of the bundle's style alone, `found` something in it, as `okfit validate` would, or searches with a
 * pattern and has the text at the start of its title or in what it reports of an example (`mentioned`). `findings` are what `okfit validate`
 * says of the text by this rule. `mode` is `null` for a text the rule does not replace or report, and `note` is a sentence
 * when no rule names the text.
 *
 * @public
 */
export const StyleWordInfo = Schema.Struct({
	text: Schema.String,
	hits: Schema.Array(
		Schema.Struct({
			text: Schema.String,
			use: Schema.Literals(["preferred", "replaced", "found", "mentioned"]),
			mode: Schema.NullOr(Schema.Literals(["report", "advise"])),
			findings: Schema.Array(Schema.String),
			rule: StyleRuleInfo,
		}),
	),
	note: Schema.NullOr(Schema.String),
});
/** @public */
export type StyleWordInfo = typeof StyleWordInfo.Type;

/**
 * How the examples of the rules came out: how many rules had some, each example that is wrong (a `bad` one its own rule finds
 * nothing in, a `good` one it does), counted from 1, the rules that report something and have no example, and those whose
 * examples were not run, because they report nothing.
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
	advice_only: Schema.Array(Schema.String),
});
/** @public */
export type StyleExamples = typeof StyleExamples.Type;

/** A style by its name: whether it is the bundle's own, and whether its rules have no mistake that keeps it from use. @public */
export const StyleNamed = Schema.Struct({
	name: Schema.String,
	description: Schema.NullOr(Schema.String),
	selected: Schema.Boolean,
	usable: Schema.Boolean,
});
/** @public */
export type StyleNamed = typeof StyleNamed.Type;

/**
 * What the writing-style rules of a bundle answer: `okfit style --format json`'s envelope, and what the MCP tool
 * `find_style_rules` says. `selected` is the style the config names, `style` that style when it can be used, and `styles`
 * every one that can be selected; `note` says that the selected one cannot be. Of the other keys only those asked for are
 * there: `overview` when nothing was or the bundle's own style, `rule`, `group` and `named_style` for a name, `word` for a
 * word, and `examples` for a check of the examples. Every text is a plugin's own, cleaned to one plain line.
 *
 * @public
 */
export const StyleEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	selected: Schema.NullOr(Schema.String),
	style: Schema.NullOr(Schema.Struct({ name: Schema.String, description: Schema.NullOr(Schema.String) })),
	styles: Schema.Array(Schema.String),
	note: Schema.NullOr(Schema.String),
	overview: Schema.optionalKey(
		Schema.Struct({
			groups: Schema.Array(StyleGroupInfo),
			/** The rules of no group. */
			rules: Schema.Array(StyleReference),
		}),
	),
	rule: Schema.optionalKey(StyleRuleInfo),
	group: Schema.optionalKey(StyleGroupInfo),
	named_style: Schema.optionalKey(StyleNamed),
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

/** Guidance, a reason or an example is what a writer came for, so it may be longer than {@link untrustedLine} lets a text be. */
const GUIDANCE_CAP = 2000;
const longLine = (text: string): string => UntrustedText.line(text, { limit: GUIDANCE_CAP });

const WORD_LIMIT = 200;

/**
 * Why `word` cannot be looked up, `undefined` when it can: it is blank, hidden characters aside, or longer than a phrase.
 *
 * @public
 */
export const styleWordProblem = (word: string): string | undefined => {
	const text = plainLine(word);
	if (text === "") return "needs a word or a phrase";
	return text.length > WORD_LIMIT ? `takes a word or a phrase of at most ${WORD_LIMIT} characters` : undefined;
};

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

/**
 * The id `name` names: itself, or the one that has it as its bare name, in `style` before anywhere else, and a rule or a group
 * before a style.
 */
const idOf = (
	book: StyleBook,
	style: ResolvedStyle | undefined,
	name: string,
): Result.Result<string, StyleNameError> => {
	const entries = namesOf(book);
	const names = [...new Set([...entries, ...book.styles])].sort();
	const refuse = (reason: StyleNameError["reason"], candidates: ReadonlyArray<string>) =>
		Result.fail(new StyleNameError({ name, reason, candidates: candidates.map(UntrustedText.verbatim) }));
	if (names.includes(name)) return Result.succeed(name);
	const wanted = localName(name);
	if (wanted === "") return refuse("unknown", []);
	if (!name.includes("/")) {
		const own = new Set([
			...(style === undefined ? [] : [style.name]),
			...(style?.rules ?? []).flatMap(({ id, group }) => (group === undefined ? [id] : [id, group])),
		]);
		const fits = (ids: ReadonlyArray<string>) => ids.filter((id) => localName(id) === name);
		const entry = fits(entries);
		const all = entry.length > 0 ? entry : fits(book.styles);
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

/** `text` as the body of a concept, which is how `okfit validate` reads it. */
const asBody = (text: string) => {
	const source = `---\ntype: Example\n---\n\n${text}\n`;
	const { concept } = Bundle.parseFile("example.md", source);
	return concept === undefined ? undefined : { source, prose: Prose.of(concept.document) };
};

/** What `rules` find in `text` by the search `find`, each finding with the stretch of text it is about. */
const findingsOf = (rules: ReadonlyArray<ResolvedStyleRule>, text: string, find: typeof Style.avoid) => {
	const body = asBody(text);
	if (body === undefined) return [];
	return find(body.prose, { name: "example", description: undefined, rules }).map(({ rule, message, range }) => ({
		rule,
		message: untrustedLine(message),
		stretch: body.source.slice(range.offset, range.offset + range.length),
	}));
};

/** What `rule` finds in `text`, by the checkers of every kind of rule, with no other rule there to cover the same text. */
const foundBy = (rule: ResolvedStyleRule, text: string): ReadonlyArray<string> =>
	[Style.sentenceLength, Style.paragraphLength, Style.avoid].flatMap((find) =>
		findingsOf([rule], text, find).map(({ message }) => message),
	);

/** Whether `rule` ever gives a finding: one that does not only advises whoever looks it up. */
const reports = (rule: ResolvedStyleRule): boolean =>
	Object.keys(Style.levels({ name: rule.id, description: undefined, rules: [rule] })).length > 0;

const examplesOf = (rules: ReadonlyArray<ResolvedStyleRule>): StyleExamples => {
	const reporting = rules.filter(reports);
	const hasExample = ({ examples = [] }: ResolvedStyleRule): boolean => examples.length > 0;
	const checked = reporting.filter(hasExample);
	const ids = (some: ReadonlyArray<ResolvedStyleRule>) => some.map(({ id }) => UntrustedText.verbatim(id));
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
									text: longLine(example[kind]),
									found,
								},
							];
				}),
			),
		),
		without: ids(reporting.filter((rule) => !hasExample(rule))),
		advice_only: ids(rules.filter((rule) => !reports(rule))),
	};
};

/** The words of `text`, each between two spaces, so that one text holds another as whole words when it includes it. */
const spaced = (text: string): string => ` ${(text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).join(" ")} `;

/**
 * Whether `rule`, which searches with patterns alone, is about `text`: its title begins with it, or what it reports of one of
 * its `bad` examples holds it. The other words of a title or an example say nothing of the rule.
 */
const mentions = (rule: ResolvedStyleRule, text: string): boolean => {
	const wanted = spaced(text);
	if (rule.check?.kind !== "pattern" || wanted.trim() === "") return false;
	return (
		spaced(rule.title).startsWith(wanted) ||
		(rule.examples ?? []).some(({ bad }) =>
			findingsOf([rule], bad, Style.avoid).some(({ stretch }) => spaced(stretch).includes(wanted)),
		)
	);
};

/** A rule that knows a word, before the rule itself is looked up. */
type Known = Omit<StyleWordInfo["hits"][number], "rule"> & { readonly id: string };

/**
 * What the rules of `style` and the other rules of `book` say of `text`, each rule once: the spelling it has in that very
 * letter case, or else the first, unless its own search reports the text, which says more than advice does.
 */
const knownOf = (book: StyleBook, style: ResolvedStyle | undefined, text: string): ReadonlyArray<Known> => {
	const rules = style?.rules ?? [];
	const inStyle = new Set(rules.map(({ id }) => id));
	const found = new Map<string, ReadonlyArray<string>>();
	for (const { rule, message } of findingsOf(rules, text, Style.avoid)) {
		const said = found.get(rule) ?? [];
		if (!said.includes(message)) found.set(rule, [...said, message]);
	}
	const byRule = new Map<string, Known>();
	for (const hit of [
		...(style === undefined ? [] : Style.words(style, text)),
		...book.words(text).filter(({ rule }) => !inStyle.has(rule)),
	]) {
		const mode = hit.use === "replaced" ? hit.mode : null;
		const findings = found.get(hit.rule) ?? [];
		if (findings.length > 0 && mode !== "report") continue;
		if (byRule.has(hit.rule) && hit.text !== text) continue;
		byRule.set(hit.rule, { id: hit.rule, text: wordLine(hit.text), use: hit.use, mode, findings });
	}
	const more = (id: string, rest: Pick<Known, "use" | "mode" | "findings">) => {
		if (!byRule.has(id)) byRule.set(id, { id, text: untrustedLine(text), ...rest });
	};
	for (const [id, findings] of found) more(id, { use: "found", mode: "report", findings });
	for (const rule of rules) if (mentions(rule, text)) more(rule.id, { use: "mentioned", mode: null, findings: [] });
	const known = [...byRule.values()];
	return [...known.filter(({ id }) => inStyle.has(id)), ...known.filter(({ id }) => !inStyle.has(id))];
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
		guidance: longLine(rule.guidance),
		why: orNull(rule.why, longLine),
		group: orNull(rule.group === undefined ? undefined : book.group(rule.group), referenceTo),
		level: reports(rule) ? rule.level : null,
		check: orNull(rule.check, checkInfo),
		examples: (rule.examples ?? []).map(({ bad, good, note }) => ({
			bad: longLine(bad),
			good: longLine(good),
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
		rules: group.rules.map((rule) => ({ ...referenceTo(rule), in_style: inStyle.has(rule.id) })),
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
	const cannotUse = selected !== "none" && style === undefined;
	const wordInfo = (word: string): StyleWordInfo => {
		// A hidden character that came with a pasted word is no part of it.
		const text = plainLine(word);
		const hits = knownOf(book, style, text).flatMap(({ id, ...hit }) => {
			const rule = ruleOf(id);
			return rule === undefined ? [] : [{ ...hit, rule: ruleInfo(rule) }];
		});
		const shown = untrustedLine(text);
		return { text: shown, hits, note: hits.length > 0 || cannotUse ? null : `No rule names "${shown}".` };
	};
	/** The rules and groups of the bundle's own style. */
	const overviewOf = ({ rules }: ResolvedStyle): NonNullable<StyleEnvelope["overview"]> => {
		const { groups, rest } = byGroup(book, rules);
		return { groups: groups.map(groupInfo), rules: rest.map(referenceTo) };
	};

	const base = {
		schema: 1 as const,
		selected: selected === "none" ? null : UntrustedText.verbatim(selected),
		style:
			style === undefined
				? null
				: { name: UntrustedText.verbatim(style.name), description: orNull(style.description, untrustedLine) },
		styles: book.styles.filter((id) => book.state(id) === "sound").map(UntrustedText.verbatim),
		note: cannotUse
			? `the selected style "${UntrustedText.verbatim(selected)}" cannot be used; okfit validate says why`
			: null,
	};
	if (query.word !== undefined) return Result.succeed({ ...base, word: wordInfo(query.word) });
	if (query.name === undefined) {
		if (style === undefined) return Result.succeed(base);
		return Result.succeed(
			query.check === true ? { ...base, examples: examplesOf(style.rules) } : { ...base, overview: overviewOf(style) },
		);
	}
	return Result.map(idOf(book, style, query.name), (id) => {
		const rule = ruleOf(id);
		const group = groupOf(id);
		const named = book.styles.includes(id) ? { id, resolved: book.resolve(id) } : undefined;
		const isOwn = named !== undefined && style?.name === id;
		/** The rules whose examples `check` runs: of a group, only those the bundle's style has. */
		const checked = (): ReadonlyArray<ResolvedStyleRule> => {
			if (rule !== undefined) return [rule];
			if (group !== undefined) return group.rules.filter((one) => inStyle.has(one.id));
			return named?.resolved?.rules ?? [];
		};
		return {
			...base,
			...(rule === undefined ? {} : { rule: ruleInfo(rule) }),
			...(group === undefined ? {} : { group: groupInfo(group) }),
			...(named === undefined
				? {}
				: {
						named_style: {
							name: UntrustedText.verbatim(id),
							description: orNull(named.resolved?.description, untrustedLine),
							selected: Style.selected(book, bundle.config.bundle) === id,
							usable: named.resolved !== undefined,
						},
					}),
			...(isOwn && query.check !== true ? { overview: overviewOf(style) } : {}),
			...(query.check === true ? { examples: examplesOf(checked()) } : {}),
		};
	});
};
