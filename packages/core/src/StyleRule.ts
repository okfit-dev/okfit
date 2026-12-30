import { Schema, SchemaTransformation } from "effect";
import { nameIsVisible, namesAreVisible } from "./internal/hiddenNames.js";
import { cutProblem, shown, shownPattern, shownSpaced, unsafeTextProblem } from "./internal/unsafeText.js";

/** A plugin's own prose: one line with no hidden character. What prints one must still clean it. */
const text = (what: string, description: string) =>
	Schema.String.annotate({ description }).check(nameIsVisible(what, unsafeTextProblem));

/** {@link text} that says something. */
const filled = (what: string, description: string) =>
	text(what, description).check(
		Schema.makeFilter((value: string) => value.trim() !== "" || `the ${what} is blank: write something`),
	);

const ids = (what: string, description: string) =>
	Schema.Array(Schema.String).annotate({ description }).check(namesAreVisible(what, unsafeTextProblem));

const limit = (description: string) =>
	Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({ description, examples: [40] });

/** Why `value` cannot be written as it is, `what` naming it: white space at an end is not seen, and never found. */
const untrimmed = (what: string, value: string): ReadonlyArray<string> =>
	value === value.trim() ? [] : [`the ${what} ${shownSpaced(value)} starts or ends with white space`];

/** Why each of `values` is nothing that can be found in prose: `what` names one of them. */
const unfindable = (what: string, values: ReadonlyArray<string>): Array<string> =>
	values.flatMap((value) =>
		/[\p{L}\p{N}]/u.test(value) ? [] : [`the ${what} ${shownSpaced(value)} holds no letter or digit`],
	);

/**
 * The severity of a rule's findings under a style that has the rule.
 *
 * @public
 */
export const StyleLevel = Schema.Literals(["info", "warn"]).annotate({
	title: "Level",
	description:
		"The severity of the rule's findings. Absent: `info` for a check of a length, `warn` for every other rule. `[lint]` and an override can still change it.",
});

/** The type of a {@link (StyleLevel:variable)}. @public */
export type StyleLevel = typeof StyleLevel.Type;

/** A regular expression as data, so that two rules compare by value. */
const PatternSource = Schema.Struct({ source: Schema.String, flags: Schema.String });

interface PatternSource extends Schema.Schema.Type<typeof PatternSource> {}

/**
 * `find` as okfit keeps and runs it: `g` and `y` are the runner's to choose, and `u` is always on unless `v` is. A copy, as
 * a regular expression can change after it was read.
 */
const patternSource = ({ source, flags }: PatternSource): PatternSource => {
	const kept = [...flags].filter((flag) => flag !== "g" && flag !== "y");
	return {
		source,
		flags: [...kept, ...(kept.includes("u") || kept.includes("v") ? [] : ["u"])].sort().join(""),
	};
};

/** Why okfit cannot search with `find`, or `true`. */
const patternIsUsable = Schema.makeFilter((find: PatternSource): true | string => {
	const { source, flags } = patternSource(find);
	try {
		return !new RegExp(source, flags).test("") || `the pattern ${shownPattern(source)} matches an empty text`;
	} catch {
		return `the pattern ${shownPattern(source)} is not valid with the flag \`u\`, which okfit adds, or with its own flags`;
	}
});

/**
 * A `RegExp` by its tag and the two texts okfit reads of it: a plugin's module may come from another realm, where
 * `instanceof` says no.
 */
const RegularExpression = Schema.declare(
	(value: unknown): value is RegExp => {
		if (Object.prototype.toString.call(value) !== "[object RegExp]") return false;
		const { source, flags } = value as Readonly<Record<string, unknown>>;
		return typeof source === "string" && typeof flags === "string";
	},
	{ message: "Expected a regular expression, such as /, since\\b/i" },
).check(patternIsUsable);

/** {@link RegularExpression} or its data, read as data. */
const PatternData = Schema.Union([RegularExpression, PatternSource.check(patternIsUsable)]).pipe(
	Schema.decodeTo(
		PatternSource,
		SchemaTransformation.transform({ decode: patternSource, encode: (find: PatternSource) => find }),
	),
);

const say = filled(
	"text",
	'What to write in its place, as the end of a sentence: `write "because" for a reason`. At most 200 characters.',
).check(Schema.makeFilter((value: string) => cutProblem("text", value)));

/**
 * One regular expression a rule searches a sentence with, and what to say when it matches. A match that reaches code is
 * dropped whole, so keep `find` short: `/, since\b/i` and not `/, since.*$/i`.
 *
 * @public
 */
export const StylePattern = Schema.Struct({
	find: RegularExpression.annotate({
		description:
			"What to search for. It reads one sentence or heading at a time and never sees code: a match that reaches code is dropped whole, so keep a pattern short. It may not match an empty text, and it must be valid with the flag `u`.",
	}),
	say,
});

/** The type of a {@link (StylePattern:variable)}. @public */
export type StylePattern = typeof StylePattern.Type;

const StylePatternData = Schema.Struct({ find: PatternData, say });

const maxWords = limit("The most words a sentence may hold.");
const maxSentences = limit("The most sentences a paragraph may hold.");

const except = Schema.Array(Schema.String)
	.annotate({ description: "Longer phrases that are correct: nothing inside one of them is reported." })
	.check(
		namesAreVisible("phrase", unsafeTextProblem),
		Schema.makeFilter((phrases: ReadonlyArray<string>) => unfindable("phrase", phrases)),
	);

const word = text("word", "The word to write. An empty text says to omit what it replaces.").check(
	Schema.makeFilter((value: string) =>
		value !== "" && value.trim() === ""
			? "the word is blank: write it empty to omit"
			: [...untrimmed("word", value), ...cutProblem("word", value)],
	),
);

const replaces = Schema.Record(Schema.String, Schema.Literals(["report", "advise"]))
	.annotate({
		description:
			"The spellings the word replaces, each reported or kept as advice for whoever looks the word up. Each form of a word is written out.",
		examples: [{ "allow-list": "report", whitelist: "advise" }],
	})
	.check(
		Schema.makeFilter((spellings: Readonly<Record<string, "report" | "advise">>) =>
			Object.entries(spellings).flatMap(([spelling, mode]) =>
				unsafeTextProblem(spelling) === undefined
					? [
							...unfindable("spelling", [spelling]),
							...untrimmed("spelling", spelling),
							...(mode === "report" ? cutProblem("spelling", spelling) : []),
						]
					: [`the spelling ${shown(spelling)} may not hold a control, bidi, zero-width or other invisible character`],
			),
		),
	);

/** What a `word` check holds beside its patterns, but for `word` and `replaces`, which a check must have. */
const wordOptions = {
	part: Schema.optionalKey(text("part of speech", "The word's part of speech: noun, verb and so on.")),
	meaning: Schema.optionalKey(text("meaning", "What the word means here.")),
	except: Schema.optionalKey(except),
	exact_case: Schema.optionalKey(
		Schema.Boolean.annotate({ description: "Whether a spelling is found in this letter case only. Absent: in any." }),
	),
};

const SentenceLength = Schema.Struct({ kind: Schema.Literal("sentence-length"), max_words: maxWords });
const ParagraphLength = Schema.Struct({ kind: Schema.Literal("paragraph-length"), max_sentences: maxSentences });

const atLeastOne = Schema.isMinLength(1);

/**
 * What a rule looks for: a sentence or a paragraph that is too long, the spellings a preferred word replaces, or regular
 * expressions.
 *
 * @public
 */
export const StyleCheck = Schema.Union([
	SentenceLength,
	ParagraphLength,
	Schema.Struct({
		kind: Schema.Literal("word"),
		word,
		replaces,
		...wordOptions,
		patterns: Schema.optionalKey(Schema.Array(StylePattern)),
	}),
	Schema.Struct({
		kind: Schema.Literal("pattern"),
		patterns: Schema.Array(StylePattern).check(atLeastOne),
		except: Schema.optionalKey(except),
	}),
]);

/** The type of a {@link (StyleCheck:variable)}. @public */
export type StyleCheck = typeof StyleCheck.Type;

/**
 * A check in a style book: a {@link (StyleCheck:variable)} with each pattern as `{ source, flags }`.
 *
 * @public
 */
export const StyleCheckData = Schema.Union([
	SentenceLength,
	ParagraphLength,
	Schema.Struct({
		kind: Schema.Literal("word"),
		word,
		replaces,
		...wordOptions,
		patterns: Schema.optionalKey(Schema.Array(StylePatternData)),
	}),
	Schema.Struct({
		kind: Schema.Literal("pattern"),
		patterns: Schema.Array(StylePatternData).check(atLeastOne),
		except: Schema.optionalKey(except),
	}),
]);

/** The type of a {@link (StyleCheckData:variable)}. @public */
export type StyleCheckData = typeof StyleCheckData.Type;

/**
 * The fields each kind of check has.
 *
 * @internal
 */
export const STYLE_CHECK_FIELDS: Readonly<Record<StyleCheckData["kind"], ReadonlyArray<string>>> = (() => {
	const [sentence, paragraph, ofWord, pattern] = StyleCheckData.members;
	return {
		"sentence-length": Object.keys(sentence.fields),
		"paragraph-length": Object.keys(paragraph.fields),
		word: Object.keys(ofWord.fields),
		pattern: Object.keys(pattern.fields),
	};
})();

/**
 * One example of a rule: the text it is against and the text to write instead.
 *
 * @public
 */
export const StyleExample = Schema.Struct({
	bad: filled("example", "Text the rule is against."),
	good: filled("example", "What to write instead."),
	note: Schema.optionalKey(text("note", "What to see in the two.")),
});

/** The type of a {@link (StyleExample:variable)}. @public */
export type StyleExample = typeof StyleExample.Type;

const title = filled("title", "A short name.");
const guidance = filled("guidance", "One sentence that tells the writer what to do.");

const ruleOptions = {
	why: Schema.optionalKey(text("reason", "The reason for the rule.")),
	examples: Schema.optionalKey(Schema.Array(StyleExample)),
	level: Schema.optionalKey(StyleLevel),
};

const ruleLinks = {
	group: Schema.optionalKey(text("group", "The group the rule belongs to.")),
	related: Schema.optionalKey(ids("rule", "Rules to read with this one. One of the two rules names the other.")),
	contrasts: Schema.optionalKey(
		ids("rule", "Rules that are easy to confuse with this one. One of the two rules names the other."),
	),
};

/**
 * One rule of a writing style, as a plugin declares it. A rule without a `check` is guidance only. A rule or a group of the
 * same plugin goes by its name, and one of another plugin by `<plugin>/<name>`.
 *
 * @public
 */
export const StyleRule = Schema.Struct({
	title,
	guidance,
	...ruleOptions,
	...ruleLinks,
	check: Schema.optionalKey(StyleCheck),
}).annotate({ title: "Style rule", description: "One rule of a writing style." });

/** The type of a {@link (StyleRule:variable)}. @public */
export type StyleRule = typeof StyleRule.Type;

const levelOf = (check: StyleCheckData | undefined): StyleLevel =>
	check?.kind === "sentence-length" || check?.kind === "paragraph-length" ? "info" : "warn";

const ruleData = { title, guidance, ...ruleOptions };

/**
 * A rule in a style book: a {@link (StyleRule:variable)} with its level always there, its patterns as data, and without
 * `group`, `related` and `contrasts`, which are edges of the graph. It also reads a rule that has no level or that holds
 * regular expressions, so a graph made by hand may hold one.
 *
 * @public
 */
export const StyleRuleData = Schema.Struct({ ...ruleData, check: Schema.optionalKey(StyleCheckData) }).pipe(
	Schema.decodeTo(
		Schema.Struct({ ...ruleData, level: StyleLevel, check: Schema.optionalKey(Schema.toType(StyleCheckData)) }),
		SchemaTransformation.transform({
			decode: (rule) => ({ ...rule, level: rule.level ?? levelOf(rule.check) }),
			encode: (rule) => rule,
		}),
	),
);

/** The type of a {@link (StyleRuleData:variable)}. @public */
export type StyleRuleData = typeof StyleRuleData.Type;

/** The fields of every kind of check but `kind`, each optional: a change keeps the kind. */
const checkChange = {
	max_words: Schema.optionalKey(maxWords),
	max_sentences: Schema.optionalKey(maxSentences),
	word: Schema.optionalKey(word),
	replaces: Schema.optionalKey(replaces),
	...wordOptions,
};

const ruleChange = {
	title: Schema.optionalKey(title),
	guidance: Schema.optionalKey(guidance),
	...ruleOptions,
	...ruleLinks,
};

/**
 * What a style changes of a rule: the fields it names, each replaced whole, those of the rule's check among them. The kind
 * of a check cannot change. `patterns: []` takes every pattern of a `word` rule away.
 *
 * @public
 */
export const StyleRuleChange = Schema.Struct({
	...ruleChange,
	check: Schema.optionalKey(
		Schema.Struct({
			...checkChange,
			patterns: Schema.optionalKey(Schema.Array(StylePattern)),
		}),
	),
});

/** The type of a {@link (StyleRuleChange:variable)}. @public */
export type StyleRuleChange = typeof StyleRuleChange.Type;

/**
 * A {@link (StyleRuleChange:variable)} in a style book: its patterns are data, and each id in it is `<plugin>/<name>`.
 *
 * @public
 */
export const StyleRuleChangeData = Schema.Struct({
	...ruleChange,
	check: Schema.optionalKey(
		Schema.Struct({
			...checkChange,
			patterns: Schema.optionalKey(Schema.Array(StylePatternData)),
		}),
	),
});

/** The type of a {@link (StyleRuleChangeData:variable)}. @public */
export type StyleRuleChangeData = typeof StyleRuleChangeData.Type;

/**
 * A group of rules: what a reader sees them under.
 *
 * @public
 */
export const StyleGroup = Schema.Struct({
	title,
	description: Schema.optionalKey(text("description", "What the rules of the group have in common.")),
}).annotate({ title: "Style group", description: "A group of style rules." });

/** The type of a {@link (StyleGroup:variable)}. @public */
export type StyleGroup = typeof StyleGroup.Type;

/**
 * One writing style: the rules it has, over those of the style it extends. `true` adds a rule, `false` removes one, and an
 * object adds the rule when the style does not have it and changes the fields it names.
 *
 * @public
 */
export const StyleDefinition = Schema.Struct({
	description: Schema.optionalKey(text("description", "Whom the style is for and what it asks, in one sentence.")),
	extends: Schema.optionalKey(
		text("style", "The style it starts from: a name of the same plugin, or `<plugin>/<style>`."),
	),
	rules: Schema.optionalKey(
		Schema.Record(Schema.String, Schema.Union([Schema.Boolean, StyleRuleChange])).annotate({
			description: "The rules it adds, removes or changes, by name.",
		}),
	),
}).annotate({ title: "Writing style", description: "One writing style of a plugin." });

/** The type of a {@link (StyleDefinition:variable)}. @public */
export type StyleDefinition = typeof StyleDefinition.Type;
