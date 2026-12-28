import type { ProseParagraph } from "@effected/markdown";
import { Schema } from "effect";
import type { KnownPlugin, UnknownLintKey } from "./FamilyConfig.js";
import { nameIsVisible } from "./internal/hiddenNames.js";
import { shown, unsafeTextProblem } from "./internal/unsafeText.js";
import type { LintConfig } from "./LintTable.js";
import { LOCAL_NAME_PATTERN } from "./ProfileCode.js";
import type { DocumentProse } from "./Prose.js";
import { Reference } from "./Reference.js";

/** The source of an anchored pattern, without its anchors. */
const bare = (pattern: RegExp): string => pattern.source.slice(1, -1);

/** The value of `[bundle] style` that selects none, so no style may have it as a name. */
const NO_STYLE = "none";

const NAME_RULE = "a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all";

/** `<style>`, or `<plugin>/<style>` for the style of a plugin. */
const SELECTION_PATTERN = new RegExp(`^(?:${bare(Reference.NAME_PATTERN)}/)?${bare(LOCAL_NAME_PATTERN)}$`, "u");

/** `[bundle] style`: the name of a style, that of a plugin's after the plugin's name, or `"none"`. */
export const StyleSelection = Schema.String.annotate({
	title: "Writing style",
	description:
		"The `[styles.<name>]` this bundle's concepts are written in, `<plugin>/<style>` for a style of a plugin in `[plugins]`, or \"none\". A selected style turns its rules on at the levels it gives them, above the profile's `[lint]` and below the project's. It is this bundle's alone: a bundle mounted from elsewhere follows its own config.",
	default: NO_STYLE,
	examples: ["plain", "house-rules/plain"],
}).check(Schema.isPattern(SELECTION_PATTERN));

const StyleLevel = (level: "info" | "warn") =>
	Schema.Literals(["info", "warn"]).annotate({
		description: "The severity of the rule's findings under this style. `[lint]` and an override can still change it.",
		default: level,
	});

/**
 * What a style asks of a phrase it avoids: the words to `use` in its place, empty to leave it out, or `false` for a phrase
 * another config layer lists and this one allows.
 *
 * @public
 */
export const StylePhrase = Schema.Union([
	Schema.Literal(false),
	Schema.Struct({
		use: Schema.String.annotate({
			description: "What to write in its place. An empty text says to leave the phrase out.",
			examples: ["to", ""],
		}).check(nameIsVisible("replacement", unsafeTextProblem)),
	}),
]);

const SentenceLengthRule = Schema.Struct({
	level: Schema.optionalKey(StyleLevel("info")),
	max_words: Schema.optionalKey(
		Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
			description:
				"The most words a sentence may hold. A code span, a path and a hyphenated compound count as one word each. Absent: sentences are not measured.",
			examples: [40],
		}),
	),
});

const AvoidRule = Schema.Struct({
	level: Schema.optionalKey(StyleLevel("warn")),
	phrases: Schema.optionalKey(
		Schema.Record(Schema.String, StylePhrase)
			.annotate({
				description:
					"The words to avoid, each a phrase with what to write in its place. A phrase is found as whole words in any letter case, outside code. Config layers merge phrase by phrase.",
				examples: [{ "in order to": { use: "to" } }],
			})
			.check(
				Schema.makeFilter((phrases) =>
					Object.keys(phrases).flatMap((phrase): Array<string> => {
						if (unsafeTextProblem(phrase) !== undefined)
							return [
								`the phrase ${shown(phrase)} may not hold a control, bidi, zero-width or other invisible character`,
							];
						return /[\p{L}\p{N}]/u.test(phrase) ? [] : [`the phrase ${shown(phrase)} holds no letter or digit`];
					}),
				),
			),
	),
});

/** The rules of a style: each is a checker's code without its `style-`. */
export const StyleRules = Schema.Struct({
	"sentence-length": Schema.optionalKey(
		SentenceLengthRule.annotate({ title: "Sentence length", description: "What `style-sentence-length` reports." }),
	),
	avoid: Schema.optionalKey(
		AvoidRule.annotate({ title: "Words to avoid", description: "What `style-avoid` reports." }),
	),
});

/**
 * One `[styles.<name>]` table: how a bundle's prose is written, as data. A config and a profile's manifest declare it the
 * same way, and it does nothing until a bundle's config selects it with `[bundle] style`.
 *
 * @public
 */
export const StyleDeclaration = Schema.Struct({
	description: Schema.optionalKey(
		Schema.String.annotate({ description: "Whom the style is for and what it asks, in one sentence." }),
	),
	rules: Schema.optionalKey(StyleRules),
}).annotate({ title: "Writing style", description: "One `[styles.<name>]` declaration." });

/** The type of a {@link (StyleDeclaration:variable)}. @public */
export type StyleDeclaration = typeof StyleDeclaration.Type;

/** `[styles]`: every declared style by name. */
export const StyleTables = Schema.Record(Schema.String, StyleDeclaration)
	.check(
		Schema.isPropertyNames(
			Schema.String.annotate({ title: "Style name", description: `A style's name: ${NAME_RULE}.` }).check(
				Schema.isPattern(LOCAL_NAME_PATTERN),
			),
		),
	)
	.check(
		Schema.makeFilter((styles: object) =>
			Object.hasOwn(styles, NO_STYLE) ? `"${NO_STYLE}" selects no style and may not name one` : true,
		),
	)
	.annotate({
		title: "Writing styles",
		description:
			"The writing styles a bundle can select with `[bundle] style`, by name. A profile may declare styles too; tables of one name merge key by key.",
	});

/**
 * The style a bundle selected, ready for its checkers and its guidance.
 *
 * @public
 */
export interface ResolvedStyle {
	readonly name: string;
	readonly description: string | undefined;
	/** The sentence limit, `undefined` when the style sets none. */
	readonly sentenceLength: { readonly level: "info" | "warn"; readonly maxWords: number } | undefined;
	/** The phrases to avoid, by phrase, those switched off left out; `undefined` when there is none. */
	readonly avoid:
		| {
				readonly level: "info" | "warn";
				readonly phrases: ReadonlyArray<{ readonly phrase: string; readonly use: string }>;
		  }
		| undefined;
}

/**
 * What the styles read of a config. `OkfitConfig` has this shape.
 *
 * @public
 */
export interface StyleConfig {
	readonly bundle?: { readonly style?: string; readonly profile?: unknown } | undefined;
	readonly styles?: Readonly<Record<string, StyleDeclaration>> | undefined;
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

const selectedName = (config: StyleConfig): string | undefined => {
	const name = config.bundle?.style;
	return name === undefined || name === NO_STYLE ? undefined : name;
};

/** The plugin a qualified name (`<plugin>/<name>`) names; `undefined` for a bare one. */
const pluginOf = (name: string): string | undefined => (name.includes("/") ? name.split("/")[0] : undefined);

/** Why no style has the selected name: `qualifier` is the plugin the name gives, `plugin` that plugin when it loaded. */
const unknownReason = (qualifier: string | undefined, plugin: KnownPlugin | undefined): string => {
	if (qualifier === undefined) return "no [styles] table declares it";
	if (plugin === undefined) return `no plugin named ${shown(qualifier)} is declared in [plugins]`;
	const styles = plugin.styles ?? [];
	const held =
		styles.length === 0 ? "it has no style" : `its styles are ${styles.map((name) => shown(name)).join(", ")}`;
	return `the plugin ${shown(qualifier)} has no such style (${held})`;
};

const resolve = (config: StyleConfig): ResolvedStyle | undefined => {
	const name = selectedName(config);
	const styles = config.styles ?? {};
	// An own key: a style may be named `constructor`.
	const declared = name !== undefined && Object.hasOwn(styles, name) ? styles[name] : undefined;
	if (name === undefined || declared === undefined) return undefined;
	const { "sentence-length": sentences, avoid } = declared.rules ?? {};
	const phrases = Object.entries(avoid?.phrases ?? {})
		.flatMap(([phrase, entry]) => (entry === false ? [] : [{ phrase, use: entry.use }]))
		.sort((a, b) => (a.phrase < b.phrase ? -1 : 1));
	return {
		name,
		description: declared.description,
		sentenceLength:
			sentences?.max_words === undefined
				? undefined
				: { level: sentences.level ?? "info", maxWords: sentences.max_words },
		avoid: phrases.length === 0 ? undefined : { level: avoid?.level ?? "warn", phrases },
	};
};

const instead = (use: string): string => (use.trim() === "" ? "leave it out" : `write ${shown(use)}`);

const sentenceLengthFindings = (
	prose: DocumentProse,
	{ maxWords }: NonNullable<ResolvedStyle["sentenceLength"]>,
): ReadonlyArray<StyleFinding> =>
	prose.sentences
		.filter(({ name, words }) => name !== "heading" && words > maxWords)
		.map(({ words, range }) => ({ message: `Sentence has ${words} words; the limit is ${maxWords}`, range }));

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

const avoidFindings = (
	prose: DocumentProse,
	{ phrases }: NonNullable<ResolvedStyle["avoid"]>,
): ReadonlyArray<StyleFinding> => {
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
							message: `${shown(phrase)}: ${instead(use)}`,
							range: paragraph.sourceRange({ offset: start, length: end - start }),
						},
					];
				})
		);
	};
	return prose.paragraphs.flatMap(inParagraph);
};

/**
 * Writing styles: which one a config selects, what it asks for in words, the levels it gives its rules, and the checkers
 * of those rules. Core ships no style and turns none on.
 *
 * @public
 */
export const Style: {
	/** The style `config` selects, `undefined` for none and for a name no style has. */
	readonly resolve: (config: StyleConfig) => ResolvedStyle | undefined;
	/**
	 * The `config-unknown-key` finding of a `[bundle] style` that names no declared style; nothing for any other. `plugins`
	 * is every plugin the config declares: a style that one which did not load may have is not reported.
	 */
	readonly unknown: (config: StyleConfig, plugins?: ReadonlyArray<KnownPlugin>) => ReadonlyArray<UnknownLintKey>;
	/** The levels `style` gives its codes: of a rule that checks something, and no other. */
	readonly levels: (style: ResolvedStyle | undefined) => LintConfig;
	/**
	 * What the style asks of a writer, one line per rule and per phrase. The words are the config's own, so a front end that
	 * prints them for an agent cleans each line as it cleans any text of a config.
	 */
	readonly guidance: (style: ResolvedStyle) => ReadonlyArray<string>;
	/** Each sentence of the running text, headings left out, that holds more words than the limit. */
	readonly sentenceLength: (
		prose: DocumentProse,
		rule: NonNullable<ResolvedStyle["sentenceLength"]>,
	) => ReadonlyArray<StyleFinding>;
	/** Each place an avoided phrase stands as whole words outside code, in any letter case, headings included. */
	readonly avoid: (prose: DocumentProse, rule: NonNullable<ResolvedStyle["avoid"]>) => ReadonlyArray<StyleFinding>;
} = {
	resolve,
	unknown: (config, plugins = []) => {
		const name = selectedName(config);
		if (name === undefined || Object.hasOwn(config.styles ?? {}, name)) return [];
		const profile = config.bundle?.profile;
		// A bare name may be a style of the plugin whose profile is chosen.
		const owner = pluginOf(name) ?? (typeof profile === "string" ? pluginOf(profile) : undefined);
		const plugin = plugins.find((known) => known.name === owner);
		if (plugin !== undefined && plugin.codes === undefined) return [];
		return [
			{
				path: ["bundle", "style"],
				message: `Unknown style ${shown(name)} in bundle.style: ${unknownReason(pluginOf(name), plugin)}`,
			},
		];
	},
	levels: (style) => ({
		...(style?.avoid === undefined ? {} : { style_avoid: style.avoid.level }),
		...(style?.sentenceLength === undefined ? {} : { style_sentence_length: style.sentenceLength.level }),
	}),
	guidance: (style) => [
		...(style.sentenceLength === undefined
			? []
			: [`Keep a sentence to at most ${style.sentenceLength.maxWords} words.`]),
		...(style.avoid?.phrases ?? []).map(({ phrase, use }) => `Avoid ${shown(phrase)}: ${instead(use)}.`),
	],
	sentenceLength: sentenceLengthFindings,
	avoid: avoidFindings,
};
