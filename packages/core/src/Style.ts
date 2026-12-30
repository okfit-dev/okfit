import type { ProseParagraph, ProseWord } from "@effected/markdown";
import { Schema } from "effect";
import type { KnownPlugin, UnknownLintKey } from "./FamilyConfig.js";
import { firstIndex, withoutCode } from "./internal/proseSearch.js";
import { named, shown } from "./internal/unsafeText.js";
import type { LintConfig } from "./LintTable.js";
import { LOCAL_NAME_PATTERN } from "./Namespace.js";
import type { DocumentProse } from "./Prose.js";
import { Reference } from "./Reference.js";
import type { ResolvedStyle, ResolvedStyleRule, StyleBook } from "./StyleBook.js";
import { byCodeUnit } from "./StyleBook.js";
import type { StyleCheckData, StyleLevel } from "./StyleRule.js";

/** The source of an anchored pattern, without its anchors. */
const bare = (pattern: RegExp): string => pattern.source.slice(1, -1);

/** The value of `[bundle] style` that selects none; no style has it as a name. */
const NO_STYLE = "none";

/** `<style>`, or `<plugin>/<style>` for the style of a plugin. */
const SELECTION_PATTERN = new RegExp(`^(?:${bare(Reference.NAME_PATTERN)}/)?${bare(LOCAL_NAME_PATTERN)}$`, "u");

/** `[bundle] style`: `<plugin>/<style>`, the bare name of a style, or `"none"`. */
export const StyleSelection = Schema.String.annotate({
	title: "Writing style",
	description:
		"The writing style of this bundle's concepts: `<plugin>/<style>` for a style of a plugin in `[plugins]`, a bare name for one of the profile's plugin or else one okfit ships, or \"none\". A selected style turns its rules on at the levels it gives them, above the profile's `[lint]` and below the project's. It is this bundle's alone: a bundle mounted from elsewhere follows its own config.",
	default: NO_STYLE,
	examples: ["plain", "house/docs"],
}).check(Schema.isPattern(SELECTION_PATTERN));

/**
 * What a config says of its style: `[bundle] style`, and `[bundle] profile`, whose plugin a bare name is looked up in first.
 * The `bundle` of an `OkfitConfig` has this shape.
 *
 * @public
 */
export interface StyleChoice {
	readonly style?: string;
	readonly profile?: unknown;
}

/**
 * One finding of a style's rule: what to say, ending in the rule's id, the rule's level, and the span of the document's
 * source it is about.
 *
 * @public
 */
export interface StyleFinding {
	readonly message: string;
	readonly level: StyleLevel;
	readonly range: { readonly offset: number; readonly length: number };
}

/** The plugin a qualified name (`<plugin>/<name>`) names; `undefined` for a bare one. */
const pluginOf = (name: unknown): string | undefined =>
	typeof name === "string" && name.includes("/") ? name.split("/")[0] : undefined;

/** The name `choice` selects a style by; `undefined` when it selects none. */
const selectedName = (choice: StyleChoice | undefined): string | undefined =>
	choice?.style === NO_STYLE ? undefined : choice?.style;

/** The id of the style in `book` that `choice` selects, sound or not; `undefined` for none and for a name no style has. */
const chosenId = (book: StyleBook, choice: StyleChoice | undefined): string | undefined => {
	const name = selectedName(choice);
	if (name === undefined) return undefined;
	const known = (id: string): boolean => book.state(id) !== undefined;
	if (pluginOf(name) !== undefined) return known(name) ? name : undefined;
	const profile = pluginOf(choice?.profile);
	// Any style may be one of a plugin that is declared and did not load, so none of okfit's own stands in for it.
	const shipped = book.plugins.filter(({ builtin }) => builtin).map((plugin) => plugin.name);
	return [...(profile === undefined ? [] : [profile]), ...shipped].map((plugin) => `${plugin}/${name}`).find(known);
};

const quoted = (names: ReadonlyArray<string>): string => names.map((name) => shown(name)).join(", ");

/** Why no style has the selected `name`; `owner` is the plugin that `name`, or else the profile, names. */
const unknownReason = (
	{ plugins, styles }: StyleBook,
	name: string,
	owner: string | undefined,
	declared: ReadonlyArray<KnownPlugin>,
): string => {
	if (owner !== undefined && ![...plugins, ...declared].some((plugin) => plugin.name === owner)) {
		return `no plugin named ${shown(owner)} is declared in [plugins]`;
	}
	const qualifier = pluginOf(name);
	if (qualifier !== undefined) {
		const own = styles.filter((id) => pluginOf(id) === qualifier).map((id) => id.slice(qualifier.length + 1));
		return `the plugin ${shown(qualifier)} has no such style (${own.length === 0 ? "it has no style" : `its styles are ${quoted(own)}`})`;
	}
	const elsewhere = styles.filter((id) => id.endsWith(`/${name}`));
	if (elsewhere.length > 0) {
		return `a bare name is a style of the profile's plugin or one okfit ships; for a plugin's style write ${elsewhere.map((id) => shown(id)).join(" or ")}`;
	}
	if (declared.some(({ codes }) => codes === undefined)) {
		return `a bare name is looked up only in the profile's plugin and in the plugins okfit ships; for a style of another plugin write ${shown(`<plugin>/${name}`)}`;
	}
	return `no plugin has a style of that name (${styles.length === 0 ? "there is no style" : `the styles are ${quoted(styles)}`})`;
};

type CheckOf<K extends string> = Extract<StyleCheckData, { readonly kind: K }>;

/** Each rule of the style that checks a `kind`, with its check. */
const rulesOf = <K extends string>(
	{ rules }: ResolvedStyle,
	kind: K,
): ReadonlyArray<{ readonly rule: ResolvedStyleRule; readonly check: CheckOf<K> }> =>
	rules.flatMap((rule) => (rule.check?.kind === kind ? [{ rule, check: rule.check as CheckOf<K> }] : []));

/** One spelling a style reports, and what to write in its place: empty to omit it. */
interface Phrase {
	readonly phrase: string;
	readonly use: string;
}

/** The spellings one rule reports: advice is for whoever looks the word up. */
const reportedBy = ({ check }: ResolvedStyleRule): ReadonlyArray<Phrase> =>
	check?.kind === "word"
		? Object.entries(check.replaces).flatMap(([phrase, mode]) =>
				mode === "report" ? [{ phrase, use: check.word }] : [],
			)
		: [];

/** The lint key of what `rule` reports; `undefined` for a rule that reports nothing. */
const keyOf = (
	rule: ResolvedStyleRule,
): "style_avoid" | "style_sentence_length" | "style_paragraph_length" | undefined => {
	switch (rule.check?.kind) {
		case "sentence-length":
			return "style_sentence_length";
		case "paragraph-length":
			return "style_paragraph_length";
		case "pattern":
			return "style_avoid";
		case "word":
			return reportedBy(rule).length > 0 || (rule.check.patterns ?? []).length > 0 ? "style_avoid" : undefined;
		default:
			return undefined;
	}
};

/** What `rule` finds at `range`: every message ends in the rule's id, which looks the rule up. */
const finding = (
	{ id, level }: Pick<ResolvedStyleRule, "id" | "level">,
	message: string,
	range: StyleFinding["range"],
): StyleFinding => ({ message: `${message} (${named(id)})`, level, range });

const sentenceLengthFindings = (prose: DocumentProse, style: ResolvedStyle): ReadonlyArray<StyleFinding> =>
	rulesOf(style, "sentence-length").flatMap(({ rule, check: { max_words } }) =>
		prose.sentences
			.filter(({ name }) => name !== "heading")
			.flatMap((sentence) => [
				{ what: "Sentence", ...sentence },
				...sentence.asides.map((aside) => ({ what: "Aside", ...aside })),
			])
			.filter(({ words }) => words > max_words)
			.map(({ what, words, range }) => finding(rule, `${what} has ${words} words; the limit is ${max_words}`, range)),
	);

const paragraphLengthFindings = (prose: DocumentProse, style: ResolvedStyle): ReadonlyArray<StyleFinding> =>
	rulesOf(style, "paragraph-length").flatMap(({ rule, check: { max_sentences } }) =>
		prose.paragraphs.flatMap((paragraph) => {
			const { kind, sentences } = paragraph;
			const first = sentences[max_sentences];
			const last = sentences.at(-1);
			if (kind !== "paragraph" || first === undefined || last === undefined) return [];
			const range = paragraph.sourceRange({
				offset: first.start,
				length: last.start + last.text.length - first.start,
			});
			return [finding(rule, `Paragraph has ${sentences.length} sentences; the limit is ${max_sentences}`, range)];
		}),
	);

/** A span of a paragraph's text. */
interface Span {
	readonly start: number;
	readonly end: number;
}

/** One thing a rule searches for, and what to say where it stands. */
interface Search {
	readonly pattern: RegExp;
	readonly says: (found: string) => string;
}

/** All that one rule searches for, its expressions ready to run. */
interface RuleSearch {
	readonly rule: ResolvedStyleRule;
	/** The word the rule prefers, which is never a finding. */
	readonly word: string | undefined;
	/** The spellings it reports, found as whole words. */
	readonly spellings: ReadonlyArray<Search>;
	/** The regular expressions of its own. */
	readonly patterns: ReadonlyArray<Search>;
	/** The longer phrases that are correct. */
	readonly except: ReadonlyArray<RegExp>;
}

const WHITE_SPACE = /\s+/gu;

/** A phrase as an expression that takes any run of white space where it has one. */
const phrasePattern = (phrase: string, exactCase = false): RegExp =>
	new RegExp(
		phrase
			.trim()
			.split(WHITE_SPACE)
			.map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&"))
			.join("\\s+"),
		exactCase ? "gu" : "giu",
	);

const searchOf = (rule: ResolvedStyleRule): RuleSearch | undefined => {
	const { check } = rule;
	if (keyOf(rule) !== "style_avoid" || (check?.kind !== "word" && check?.kind !== "pattern")) return undefined;
	const { word, exact_case } = check.kind === "word" ? check : { word: undefined, exact_case: undefined };
	return {
		rule,
		word,
		spellings: reportedBy(rule).map(({ phrase, use }) => ({
			pattern: phrasePattern(phrase, exact_case),
			says: () => `${shown(phrase)}: ${use === "" ? "omit it" : `write ${shown(use)}`}`,
		})),
		patterns: (check.patterns ?? []).map(({ find, say }) => ({
			pattern: new RegExp(find.source, `${find.flags}g`),
			says: (found) => `${shown(found)}: ${named(say)}`,
		})),
		except: (check.except ?? []).map((phrase) => phrasePattern(phrase, exact_case)),
	};
};

const searches = new WeakMap<ResolvedStyle, ReadonlyArray<RuleSearch>>();

/** What each rule of `style` searches for, made once for the style and not for each document. */
const searchesOf = (style: ResolvedStyle): ReadonlyArray<RuleSearch> => {
	const held = searches.get(style);
	if (held !== undefined) return held;
	const made = style.rules.flatMap((rule) => searchOf(rule) ?? []);
	searches.set(style, made);
	return made;
};

/** Where `pattern` matches in `text`, an empty match passed over; `from` is the offset of `text` in its paragraph. */
const matchesIn = (text: string, pattern: RegExp, from = 0): ReadonlyArray<Span> =>
	Array.from(text.matchAll(pattern), ({ 0: { length }, index }) => ({
		start: from + index,
		end: from + index + length,
	})).filter(({ start, end }) => end > start);

/** The value of `make`, made when it is first asked for. */
const once = <A extends object>(make: () => A): (() => A) => {
	let held: A | undefined;
	return () => {
		held ??= make();
		return held;
	};
};

/** Whether `span` is whole words, none of them code: no word reaches past either end of it. */
const isWholeWords = (words: ReadonlyArray<ProseWord>, { start, end }: Span): boolean => {
	for (let at = firstIndex(words, ({ offset, length }) => offset + length > start); at < words.length; at++) {
		const { offset, length, code } = words[at] as ProseWord;
		if (offset >= end) break;
		if (code || offset < start || offset + length > end) return false;
	}
	return true;
};

const avoidFindings = (prose: DocumentProse, style: ResolvedStyle): ReadonlyArray<StyleFinding> => {
	const wanted = searchesOf(style);
	if (wanted.length === 0) return [];
	return prose.paragraphs.flatMap((paragraph) => findingsIn(paragraph, wanted));
};

const findingsIn = (paragraph: ProseParagraph, wanted: ReadonlyArray<RuleSearch>): ReadonlyArray<StyleFinding> => {
	const { text, codeSpans } = paragraph;
	const words = once(() => paragraph.words());
	const phrases = (pattern: RegExp): ReadonlyArray<Span> =>
		matchesIn(text, pattern).filter((span) => isWholeWords(words(), span));

	// A pattern sees one sentence at a time, or a whole heading.
	const units = once(() => {
		const hidden = withoutCode(paragraph);
		return paragraph.kind === "heading"
			? [{ from: 0, text: hidden }]
			: paragraph.sentences.map(({ start, text: { length } }) => ({
					from: start,
					text: hidden.slice(start, start + length),
				}));
	});
	const touchesCode = ({ start, end }: Span): boolean =>
		(codeSpans[firstIndex(codeSpans, ({ offset, length }) => offset + length > start)]?.offset ?? end) < end;

	const hits = wanted.flatMap(({ rule, word, spellings, patterns, except }) => {
		const correct = once(() => except.map(phrases));
		const isCorrect = ({ start, end }: Span): boolean =>
			text.slice(start, end).replace(WHITE_SPACE, " ") === word ||
			correct().some((spans) => (spans[firstIndex(spans, (span) => span.end >= end)]?.start ?? end) <= start);
		const placed = (spans: ReadonlyArray<Span>, says: Search["says"]) =>
			spans
				.filter((span) => !isCorrect(span))
				.map(({ start, end }) => ({ rule, start, end, says: says(text.slice(start, end)) }));
		return [
			...spellings.flatMap(({ pattern, says }) => placed(phrases(pattern), says)),
			...patterns.flatMap(({ pattern, says }) => {
				const spans = units().flatMap((unit) => matchesIn(unit.text, pattern, unit.from));
				return placed(
					spans.filter((span) => !touchesCode(span)),
					says,
				);
			}),
		];
	});

	// One finding for one stretch of text: the hit that starts first, of those the longest, then by the rule's id,
	// and within a rule its spellings before its patterns, as they are listed.
	let covered = 0;
	return hits
		.sort((a, b) => a.start - b.start || b.end - a.end || byCodeUnit(a.rule.id, b.rule.id))
		.flatMap(({ rule, start, end, says }) => {
			if (start < covered) return [];
			covered = end;
			return [finding(rule, says, paragraph.sourceRange({ offset: start, length: end - start }))];
		});
};

/** The spellings the style reports, by spelling. */
const phrasesOf = ({ rules }: ResolvedStyle): ReadonlyArray<Phrase> =>
	rules.flatMap(reportedBy).sort((a, b) => byCodeUnit(a.phrase, b.phrase));

/** Whether the lines about limits and spellings say what `rule` asks for. */
const isSaid = (rule: ResolvedStyleRule): boolean =>
	rule.check?.kind === "sentence-length" || rule.check?.kind === "paragraph-length" || reportedBy(rule).length > 0;

/**
 * Writing styles: which one of a book a config selects, what it asks for in words, the levels it gives its rules, and the
 * checkers of those rules. Core ships no style and turns none on.
 *
 * @public
 */
export const Style: {
	/**
	 * The style of `book` that `choice` selects: `undefined` for none, for a name no style has and for a style with a problem.
	 * A bare name is looked up in the plugin of the profile, then in the plugins okfit ships.
	 */
	readonly resolve: (book: StyleBook, choice: StyleChoice | undefined) => ResolvedStyle | undefined;
	/**
	 * The `config-unknown-key` finding of a `[bundle] style` that no style of `book` has; nothing for any other. `plugins`
	 * is every plugin the config declares: a style that one which did not load may have is not reported, and neither is one
	 * whose rules have a problem, which `book` lists.
	 */
	readonly unknown: (
		book: StyleBook,
		choice: StyleChoice | undefined,
		plugins?: ReadonlyArray<KnownPlugin>,
	) => ReadonlyArray<UnknownLintKey>;
	/** The levels `style` gives its codes, each the highest of the rules that report it, and no level for a code of none. */
	readonly levels: (style: ResolvedStyle | undefined) => LintConfig;
	/**
	 * What the style asks of a writer: one line per limit and per spelling to avoid, and the guidance of every other rule. The
	 * words are a plugin's own, so a front end that prints them for an agent cleans each line.
	 */
	readonly guidance: (style: ResolvedStyle) => ReadonlyArray<string>;
	/**
	 * Each sentence of the running text, headings left out, that holds more words than the style allows, and each aside in
	 * one that does. A sentence counts an aside as one word.
	 */
	readonly sentenceLength: (prose: DocumentProse, style: ResolvedStyle) => ReadonlyArray<StyleFinding>;
	/**
	 * Each paragraph of its own, no list item among them, that holds more sentences than the style allows: its text from the
	 * first sentence past the limit to its end.
	 */
	readonly paragraphLength: (prose: DocumentProse, style: ResolvedStyle) => ReadonlyArray<StyleFinding>;
	/**
	 * Each place in the running text, headings included, where a spelling the style reports stands as whole words or a pattern
	 * of the style matches. A pattern is matched on one sentence or one heading at a time. Neither touches code, nor text
	 * inside a phrase the rule excepts, nor the very word the rule prefers. Where several overlap, the one that starts first
	 * is given, of those the longest, and then the one whose rule's id comes first.
	 */
	readonly avoid: (prose: DocumentProse, style: ResolvedStyle) => ReadonlyArray<StyleFinding>;
} = {
	resolve: (book, choice) => {
		const id = chosenId(book, choice);
		return id === undefined ? undefined : book.resolve(id);
	},
	unknown: (book, choice, plugins = []) => {
		const name = selectedName(choice);
		if (name === undefined || chosenId(book, choice) !== undefined) return [];
		const owner = pluginOf(name) ?? pluginOf(choice?.profile);
		if (plugins.some((plugin) => plugin.name === owner && plugin.codes === undefined)) return [];
		return [
			{
				path: ["bundle", "style"],
				message: `Unknown style ${shown(name)} in bundle.style: ${unknownReason(book, name, owner, plugins)}`,
			},
		];
	},
	levels: (style) => {
		const levels: { [K in NonNullable<ReturnType<typeof keyOf>>]?: StyleLevel } = {};
		for (const rule of style?.rules ?? []) {
			const key = keyOf(rule);
			if (key !== undefined && levels[key] !== "warn") levels[key] = rule.level;
		}
		return levels;
	},
	guidance: (style) => [
		...rulesOf(style, "sentence-length").map(({ check }) => `Keep a sentence to at most ${check.max_words} words.`),
		...rulesOf(style, "paragraph-length").map(
			({ check }) => `Keep a paragraph to at most ${check.max_sentences} sentences.`,
		),
		...phrasesOf(style).map(({ phrase, use }) =>
			use === "" ? `Omit ${shown(phrase)}.` : `Avoid ${shown(phrase)}: write ${shown(use)}.`,
		),
		...style.rules.filter((rule) => !isSaid(rule)).map(({ guidance }) => guidance),
	],
	sentenceLength: sentenceLengthFindings,
	paragraphLength: paragraphLengthFindings,
	avoid: avoidFindings,
};
