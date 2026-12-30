import type { ProseParagraph } from "@effected/markdown";
import { Schema } from "effect";
import type { KnownPlugin, UnknownLintKey } from "./FamilyConfig.js";
import { shown } from "./internal/unsafeText.js";
import type { LintConfig } from "./LintTable.js";
import { LOCAL_NAME_PATTERN } from "./Namespace.js";
import type { DocumentProse } from "./Prose.js";
import { Reference } from "./Reference.js";
import type { ResolvedStyle, StyleBook } from "./StyleBook.js";
import type { StyleLevel } from "./StyleRule.js";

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
 * One finding of a style's rule: what to say, and the span of the document's source it is about.
 *
 * @public
 */
export interface StyleFinding {
	readonly message: string;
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

/** The most words each `sentence-length` rule of the style allows. */
const wordLimits = ({ rules }: ResolvedStyle): ReadonlyArray<number> =>
	rules.flatMap(({ check }) => (check?.kind === "sentence-length" ? [check.max_words] : []));

/** One spelling a style reports, and what to write in its place: empty to omit it. */
interface Phrase {
	readonly phrase: string;
	readonly use: string;
}

/** The spellings one rule reports: advice is for whoever looks the word up. */
const reportedBy = ({ check }: ResolvedStyle["rules"][number]): ReadonlyArray<Phrase> =>
	check?.kind === "word"
		? Object.entries(check.replaces).flatMap(([phrase, mode]) =>
				mode === "report" ? [{ phrase, use: check.word }] : [],
			)
		: [];

/** The spellings the style reports, by spelling. */
const phrasesOf = ({ rules }: ResolvedStyle): ReadonlyArray<Phrase> =>
	rules.flatMap(reportedBy).sort((a, b) => (a.phrase < b.phrase ? -1 : 1));

/** The lint key of what `rule` reports; `undefined` for a rule that reports nothing. */
const keyOf = (rule: ResolvedStyle["rules"][number]): "style_avoid" | "style_sentence_length" | undefined =>
	rule.check?.kind === "sentence-length"
		? "style_sentence_length"
		: reportedBy(rule).length > 0
			? "style_avoid"
			: undefined;

const sentenceLengthFindings = (prose: DocumentProse, style: ResolvedStyle): ReadonlyArray<StyleFinding> =>
	wordLimits(style).flatMap((maxWords) =>
		prose.sentences
			.filter(({ name, words }) => name !== "heading" && words > maxWords)
			.map(({ words, range }) => ({ message: `Sentence has ${words} words; the limit is ${maxWords}`, range })),
	);

/** A phrase as a pattern: any letter case, and any run of white space where it has one. */
const patternOf = (phrase: string): RegExp =>
	new RegExp(
		phrase
			.trim()
			.split(/\s+/u)
			.map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&"))
			.join("\\s+"),
		"giu",
	);

const avoidFindings = (prose: DocumentProse, style: ResolvedStyle): ReadonlyArray<StyleFinding> => {
	const phrases = phrasesOf(style);
	if (phrases.length === 0) return [];
	const wanted = phrases.map(({ phrase, use }) => ({ phrase, use, pattern: patternOf(phrase) }));
	const inParagraph = (paragraph: ProseParagraph): ReadonlyArray<StyleFinding> => {
		const matches = wanted.flatMap(({ phrase, use, pattern }) =>
			[...paragraph.text.matchAll(pattern)].map((match) => ({
				phrase,
				use,
				start: match.index,
				end: match.index + match[0].length,
			})),
		);
		if (matches.length === 0) return [];
		const words = paragraph.words().map(({ offset, length, code }) => ({ start: offset, end: offset + length, code }));
		let covered = 0;
		return (
			matches
				// Whole words, none of them code: no word reaches past either end of the match.
				.filter(
					({ start, end }) =>
						!words.some(
							(word) => word.start < end && word.end > start && (word.code || word.start < start || word.end > end),
						),
				)
				// Of phrases that overlap, the first is reported, and of those that start together the longest.
				.sort((a, b) => a.start - b.start || b.end - a.end)
				.flatMap(({ phrase, use, start, end }) => {
					if (start < covered) return [];
					covered = end;
					return [
						{
							message: `${shown(phrase)}: ${use === "" ? "omit it" : `write ${shown(use)}`}`,
							range: paragraph.sourceRange({ offset: start, length: end - start }),
						},
					];
				})
		);
	};
	return prose.paragraphs.flatMap(inParagraph);
};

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
	 * What the style asks of a writer, one line per limit, per spelling to avoid and per rule that okfit does not look for. The
	 * words are a plugin's own, so a front end that prints them for an agent cleans each line.
	 */
	readonly guidance: (style: ResolvedStyle) => ReadonlyArray<string>;
	/** Each sentence of the running text, headings left out, that holds more words than the style allows. */
	readonly sentenceLength: (prose: DocumentProse, style: ResolvedStyle) => ReadonlyArray<StyleFinding>;
	/** Each place a spelling the style reports stands as whole words outside code, in any letter case, headings included. */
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
		const levels: { style_avoid?: StyleLevel; style_sentence_length?: StyleLevel } = {};
		for (const rule of style?.rules ?? []) {
			const key = keyOf(rule);
			if (key !== undefined && levels[key] !== "warn") levels[key] = rule.level;
		}
		return levels;
	},
	guidance: (style) => [
		...wordLimits(style).map((maxWords) => `Keep a sentence to at most ${maxWords} words.`),
		...phrasesOf(style).map(({ phrase, use }) =>
			use === "" ? `Omit ${shown(phrase)}.` : `Avoid ${shown(phrase)}: write ${shown(use)}.`,
		),
		...style.rules.filter((rule) => keyOf(rule) === undefined).map(({ guidance }) => guidance),
	],
	sentenceLength: sentenceLengthFindings,
	avoid: avoidFindings,
};
