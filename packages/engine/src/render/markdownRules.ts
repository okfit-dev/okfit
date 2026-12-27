import type { FileSelector } from "@okfit/core";
import { FileKind, MARKDOWN_RULES, MarkdownCode, OkfitConfig, lintKeyFor } from "@okfit/core";
import { Schema } from "effect";

const RuleSettings = Schema.Record(Schema.String, Schema.Unknown);
const ResolvedLevel = Schema.Literals(["error", "warning", "info", "off"]);

/**
 * What one `[overrides.<id>]` changes of a markdown rule for the files it selects: its `severity` or its `settings`, never
 * both. `files` are globs from the project root, `kinds` the kinds of file; an override with both selects a file that fits both.
 *
 * @public
 */
export const ContextMarkdownRuleOverride = Schema.Struct({
	files: Schema.optionalKey(Schema.Array(Schema.String)),
	kinds: Schema.optionalKey(Schema.Array(FileKind)),
	severity: Schema.optionalKey(ResolvedLevel),
	settings: Schema.optionalKey(RuleSettings),
});
/** @public */
export type ContextMarkdownRuleOverride = typeof ContextMarkdownRuleOverride.Type;

/**
 * One markdown rule that reports somewhere in the bundle: its code, its key in `[lint.markdown]`, markdownlint's own name for
 * it (`null` for a rule of okfit's or the project's own), what it asks (`null` for a project's own), and its severity,
 * `off` when only an override turns it on. `settings` and `overrides` are left out when the config sets none; the overrides
 * that set a severity come first, then those that set settings, each group in the order they apply.
 *
 * @public
 */
export const ContextMarkdownRule = Schema.Struct({
	code: Schema.String,
	key: Schema.String,
	name: Schema.NullOr(Schema.String),
	description: Schema.NullOr(Schema.String),
	severity: ResolvedLevel,
	settings: Schema.optionalKey(RuleSettings),
	overrides: Schema.optionalKey(Schema.Array(ContextMarkdownRuleOverride)),
});
/** @public */
export type ContextMarkdownRule = typeof ContextMarkdownRule.Type;

const PREFIX = "markdown/";

/** The keys of `[lint.markdown]`, in any table of the config, that name no rule of okfit's: a project's own, when it has a module of them. */
const customKeys = (config: OkfitConfig): ReadonlyArray<string> => {
	if (Object.keys(config.markdown?.custom_rules ?? {}).length === 0) return [];
	const known = new Set(["default", ...MARKDOWN_RULES.map(({ key }) => key)]);
	const tables = [config.lint, ...Object.values(config.overrides ?? {}).map(({ lint }) => lint)];
	const keys = tables.flatMap((lint) => {
		const table = lint?.markdown;
		return typeof table === "object" ? Object.keys(table) : [];
	});
	return [...new Set(keys)]
		.filter((key) => !known.has(key) && Schema.is(MarkdownCode)(`${PREFIX}${key.replaceAll("_", "-")}`))
		.sort();
};

const selectorOf = ({ files, kinds }: FileSelector): FileSelector => ({
	...(files === undefined ? {} : { files }),
	...(kinds === undefined ? {} : { kinds }),
});

/**
 * The markdown rules that report somewhere in a bundle with `config`, in the order of `MARKDOWN_RULES` and then the project's
 * own by name. A rule that is off everywhere is left out. Settings are as the config wrote them, so a front end cleans them.
 *
 * @internal
 */
export const describeMarkdownRules = (config: OkfitConfig): ReadonlyArray<ContextMarkdownRule> => {
	const scoped = OkfitConfig.scopedMarkdownSettings(config);
	const rules = [
		...MARKDOWN_RULES,
		...customKeys(config).map((key) => ({
			code: MarkdownCode.make(`${PREFIX}${key.replaceAll("_", "-")}`),
			key: lintKeyFor(key),
			name: null,
			description: null,
		})),
	];
	return rules.flatMap(({ code, key, name, description }): ReadonlyArray<ContextMarkdownRule> => {
		const levels = OkfitConfig.scopedSeverityFor(config, code);
		if (levels.severity === "off" && levels.overrides.every(({ severity }) => severity === "off")) return [];
		const alias = code.slice(PREFIX.length);
		const settings = scoped.rules.get(alias);
		const overrides: ReadonlyArray<ContextMarkdownRuleOverride> = [
			...levels.overrides.map((override) => ({ ...selectorOf(override), severity: override.severity })),
			...scoped.overrides.flatMap((override) => {
				const set = override.rules.get(alias);
				return set === undefined ? [] : [{ ...selectorOf(override), settings: set }];
			}),
		];
		return [
			{
				code,
				key,
				name,
				description,
				severity: levels.severity,
				...(settings === undefined ? {} : { settings }),
				...(overrides.length === 0 ? {} : { overrides }),
			},
		];
	});
};
