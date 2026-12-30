import type { PluginDefinition, ResolvedStyle, ResolvedStyleRule, StyleCheckData } from "@okfit/core";
import { Bundle, Plugin, Prose, Style, StyleBook } from "@okfit/core";
import { Result } from "effect";
import { okfitPlugin } from "../../src/okfit/plugin.js";

/** `plugin` as the engine takes it, by the contract's one strict decoder; it throws with every problem when it is refused. */
const accepted = (plugin: PluginDefinition, builtin: boolean): PluginDefinition => {
	const result = Plugin.decode(plugin, { builtin });
	if (Result.isFailure(result)) throw new Error(`${plugin.name} is refused: ${JSON.stringify(result.failure)}`);
	return result.success;
};

/** The book of the plugin okfit ships and then of `plugins`. */
export const bookOf = (...plugins: ReadonlyArray<PluginDefinition>): StyleBook =>
	StyleBook.of([
		{ ...accepted(okfitPlugin, true), builtin: true },
		...plugins.map((plugin) => accepted(plugin, false)),
	]);

/** The spellings that `rules` report, or those they only advise on. */
export const spellingsOf = (
	rules: ReadonlyArray<ResolvedStyleRule>,
	kind: "report" | "advise",
): ReadonlyArray<string> =>
	rules.flatMap(({ check }) =>
		check?.kind === "word"
			? Object.entries(check.replaces).flatMap(([text, mode]) => (mode === kind ? [text] : []))
			: [],
	);

/** What `rules` find in `text`, read as the body of a concept: the message of each finding. */
export const foundIn = (rules: ReadonlyArray<ResolvedStyleRule>, text: string): ReadonlyArray<string> => {
	const { concept } = Bundle.parseFile("example.md", `---\ntype: Example\n---\n\n${text}\n`);
	if (concept === undefined) throw new Error(`the text is no concept: ${text}`);
	const prose = Prose.of(concept.document);
	const style: ResolvedStyle = { name: "test/style", description: undefined, rules };
	return [Style.sentenceLength, Style.paragraphLength, Style.avoid].flatMap((find) =>
		find(prose, style).map(({ message }) => message),
	);
};

type PatternData = NonNullable<Extract<StyleCheckData, { readonly kind: "word" }>["patterns"]>[number];

/** The parts of what `rule` searches for, each as a rule of its own: one spelling it reports, or one pattern. */
const partsOf = (rule: ResolvedStyleRule): ReadonlyArray<readonly [name: string, rule: ResolvedStyleRule]> => {
	const { check } = rule;
	if (check?.kind !== "word" && check?.kind !== "pattern") return [];
	const only = (patterns: ReadonlyArray<PatternData>, replaces: Record<string, "report">): ResolvedStyleRule => ({
		...rule,
		check: check.kind === "word" ? { ...check, replaces, patterns } : { ...check, patterns },
	});
	const spellings = check.kind === "word" ? Object.entries(check.replaces) : [];
	return [
		...spellings.flatMap(([text, mode]) =>
			mode === "report" ? [[text, only([], { [text]: "report" })] as const] : [],
		),
		...(check.patterns ?? []).map((pattern) => [`/${pattern.find.source}/`, only([pattern], {})] as const),
	];
};

/** The most times a pattern may repeat something. */
const MOST_REPEATS = 100;

/**
 * Whether `source` repeats something without a limit (`*`, `+` or `{2,}`) or with one above {@link MOST_REPEATS}. A regular
 * expression that does not looks at a small number of characters from each place it starts at, so its work grows with the
 * length of the text and no faster.
 */
export const repeatsTooOften = (source: string): boolean => {
	const bare = source.replace(/\\./gu, "x").replace(/\[[^\]]*\]/gu, "x");
	return (
		/[*+]|\{\d+,\}/u.test(bare) ||
		Array.from(bare.matchAll(/\{(?:\d+,)?(\d+)\}/gu), ([, most]) => Number(most)).some((most) => most > MOST_REPEATS)
	);
};

const textsOf = ({ guidance, why, check, examples = [] }: ResolvedStyleRule): ReadonlyArray<string> => [
	guidance,
	why ?? "",
	...(check?.kind === "word" ? [check.meaning ?? ""] : []),
	...(check?.kind === "word" || check?.kind === "pattern" ? (check.patterns ?? []).map(({ say }) => say) : []),
	...examples.flatMap(({ good, note }) => [good, note ?? ""]),
];

/**
 * What is wrong with the rules `plugin` brings to the style `name` of `book`, one line each: a rule the style lacks, one
 * with no group, no reason or no example, an example that its rule does not judge as it says, a spelling or a pattern that no example
 * shows, a pattern whose work may grow faster than the text, and a text that the style itself would report.
 */
export const styleProblems = (book: StyleBook, name: string): ReadonlyArray<string> => {
	const style = book.resolve(name);
	if (style === undefined) return [`${name} does not resolve`, ...book.problems.map(({ message }) => message)];
	const plugin = name.slice(0, name.indexOf("/") + 1);
	return style.rules
		.filter(({ id }) => id.startsWith(plugin))
		.flatMap((rule) => {
			const { id, group, why, examples = [] } = rule;
			const reports = Object.keys(Style.levels({ ...style, rules: [rule] })).length > 0;
			const bad = examples.map((example) => example.bad);
			return [
				...(group === undefined || book.group(group) === undefined ? ["has no group"] : []),
				...(why === undefined ? ["has no reason"] : []),
				...(examples.length === 0 ? ["has no example"] : []),
				...examples.flatMap(({ bad, good }) => [
					...(bad === good ? [`has an example with no choice: ${bad}`] : []),
					...(reports && foundIn([rule], bad).length === 0 ? [`finds nothing in: ${bad}`] : []),
				]),
				...partsOf(rule).flatMap(([part, alone]) => [
					...(bad.some((text) => foundIn([alone], text).length > 0) ? [] : [`has no example of ${part}`]),
					...(part.startsWith("/") && repeatsTooOften(part) ? [`repeats too often: ${part}`] : []),
				]),
				...textsOf(rule).flatMap((text) => foundIn(style.rules, text).map((found) => `says ${found} in: ${text}`)),
			].map((problem) => `${id} ${problem}`);
		});
};
