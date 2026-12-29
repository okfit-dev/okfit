import type { CoreCodeNamespace } from "./CoreCode.js";
import { CORE_CODE_NAMESPACES, coreNamespaceOf } from "./CoreCode.js";
import type { MarkdownRule } from "./internal/checks/markdown.js";
import { MARKDOWN_RULE_LIST } from "./internal/checks/markdown.js";
import { pathKey } from "./internal/unknownPaths.js";
import { shown } from "./internal/unsafeText.js";
import type { LintConfig } from "./LintTable.js";
import { CORE_KEYS, isTable, lintKeyFor } from "./LintTable.js";
import type { OkfitConfig } from "./OkfitConfig.js";

/**
 * A plugin the bundle uses, the one its profile comes from or one its config declares, as the checks of a config's names
 * need it: the local names of its codes, its styles and its profiles. All are `undefined` when the plugin did not load:
 * then nobody knows its names, and none is called unknown.
 *
 * @public
 */
export interface KnownPlugin {
	readonly name: string;
	readonly codes: ReadonlyArray<string> | undefined;
	readonly styles: ReadonlyArray<string> | undefined;
	readonly profiles: ReadonlyArray<string> | undefined;
}

/**
 * One lint key that sets nothing. `path` runs from the root of the config: `["lint", "recipes", "missing_foto"]`,
 * `["lint", "cooking"]` for a table that is no plugin's of the bundle, or
 * `["overrides", "generated", "lint", "cooking"]` for one in an override.
 *
 * @public
 */
export interface UnknownLintKey {
	readonly path: ReadonlyArray<string>;
	readonly message: string;
}

const quoted = (names: ReadonlyArray<string>): string => names.map((name) => `"${name}"`).join(", ");

/** The finding for the key at `path`: the path as `OkfitConfig.unknownPaths` spells one, on one plain line, then why. */
const unknownAt = (path: ReadonlyArray<string>, reason?: string): UnknownLintKey => ({
	path,
	message: `Unknown config key ${shown(path.map(pathKey).join("."))}${reason === undefined ? "" : `: ${reason}`}`,
});

/**
 * Whether `key` is spelt as a code of `family` is in its table: no hyphen, and an alias once its underscores are hyphens.
 */
const spellsCodeOf = (family: CoreCodeNamespace, key: string): boolean =>
	!key.includes("-") && coreNamespaceOf(`${family.name}/${key.replaceAll("_", "-")}`) !== undefined;

/** The rule markdownlint numbers `name` (`MD013`), in any letter case; `undefined` when `name` is no such number. */
const numberedRule = (name: string): MarkdownRule | undefined => {
	const number = name.toUpperCase();
	return MARKDOWN_RULE_LIST.find((rule) => rule.name === number);
};

/**
 * Why `key` of the table of `family` sets nothing, with the spelling to use when there is one; `undefined` when it sets
 * something.
 */
const familyKeyProblem = (family: CoreCodeNamespace, key: string): string | undefined => {
	if (key === "default" || spellsCodeOf(family, key)) return undefined;
	const numbered = family.name === "markdown" ? numberedRule(key) : undefined;
	if (numbered !== undefined) return `${numbered.name} is written "${numbered.key}"`;
	const spelling = lintKeyFor(key);
	return spellsCodeOf(family, spelling)
		? `write it "${spelling}"`
		: `a key of [lint.${family.name}] is "default" or a rule's name, in lower case with hyphens written as underscores`;
};

/** Why `key` of the table of a plugin with these `codes` sets nothing, or `undefined` when one of them spells it. */
const pluginKeyProblem = (plugin: string, codes: ReadonlyArray<string>, key: string): string | undefined => {
	const known = codes.map(lintKeyFor);
	if (known.includes(key)) return undefined;
	if (key === "default") {
		const families = CORE_CODE_NAMESPACES.map(({ name }) => `[lint.${name}]`).join(", ");
		return `"default" sets nothing in a plugin's table, only in ${families}`;
	}
	const declared = known.length === 0 ? "it declares no code" : `its codes are ${quoted(known)}`;
	return `the plugin "${plugin}" has no such code (${declared})`;
};

/** Why the table `name` sets nothing, with the table to write when `name` is that of a profile. */
const unknownNamespace = (name: string, plugins: ReadonlyArray<KnownPlugin>): string => {
	const holder = plugins.find(({ profiles }) => profiles?.includes(name));
	if (holder !== undefined) {
		return `the codes of the profile ${shown(name)} have the name of its plugin, so write [lint.${holder.name}]`;
	}
	return plugins.length === 0
		? "no plugin is loaded for the bundle"
		: `no plugin of the bundle is named ${shown(name)} (it has ${quoted(plugins.map((known) => known.name))})`;
};

/**
 * The keys of one lint table that set no severity, for the `config-unknown-key` finding, in file order. `at` is where the
 * table sits: `["lint"]`, or `["overrides", "generated", "lint"]`. Reported are:
 *
 * - a `[lint.<namespace>]` table that is neither a family's core owns nor a plugin's of the bundle (one finding for the
 *   table, which says what to write when a plugin has a profile of that name);
 * - a key of a loaded plugin's own table that none of its codes spells, `default` among them;
 * - a key of a core-owned family's table (`[lint.markdown]`) that is not `default` and that no code of the family could be
 *   spelt as. A well-formed key that names no rule is left to {@link unknownMarkdownRules}.
 *
 * Core's keys are never reported.
 *
 * It reports only what the `lint` value it is given still holds. A stray scalar directly under `[lint]` never reaches
 * it from a config file or a plugin's definition: the config wire drops it and records it in `OkfitConfig.unknownPaths`
 * (`lint.<key>`), and a definition's strict schema refuses it. A non-table value that is not a core key is reported
 * defensively, for a `lint` built by another route. Pure: the caller passes
 * every plugin of the bundle, and decides the finding's severity from `config_unknown_key`.
 *
 * @public
 */
export const unknownLintKeys = (
	lint: LintConfig | undefined,
	plugins: ReadonlyArray<KnownPlugin> = [],
	at: ReadonlyArray<string> = ["lint"],
): ReadonlyArray<UnknownLintKey> => {
	if (lint === undefined) return [];
	const problems: Array<UnknownLintKey> = [];
	for (const [name, value] of Object.entries(lint)) {
		if (CORE_KEYS.has(name)) continue;
		if (!isTable(value)) {
			problems.push(unknownAt([...at, name]));
			continue;
		}
		const family = CORE_CODE_NAMESPACES.find((namespace) => namespace.name === name);
		const plugin = plugins.find((known) => known.name === name);
		// Nobody knows the codes of a plugin that did not load.
		if (plugin !== undefined && plugin.codes === undefined) continue;
		const problemOf =
			family !== undefined
				? (key: string) => familyKeyProblem(family, key)
				: plugin?.codes !== undefined
					? pluginKeyProblem.bind(undefined, name, plugin.codes)
					: undefined;
		if (problemOf === undefined) {
			problems.push(unknownAt([...at, name], unknownNamespace(name, plugins)));
			continue;
		}
		for (const key of Object.keys(value)) {
			const reason = problemOf(key);
			if (reason !== undefined) problems.push(unknownAt([...at, name, key], reason));
		}
	}
	return problems;
};

/**
 * {@link unknownLintKeys} over `[lint]`, then over the `lint` of each `[overrides.<id>]`, ids sorted: every lint key of a
 * config or a definition that sets nothing.
 *
 * @public
 */
export const unknownFamilyKeys = (
	config: Pick<OkfitConfig, "lint" | "overrides">,
	plugins: ReadonlyArray<KnownPlugin> = [],
): ReadonlyArray<UnknownLintKey> => [
	...unknownLintKeys(config.lint, plugins),
	...Object.entries(config.overrides ?? {})
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.flatMap(([id, override]) => unknownLintKeys(override.lint, plugins, ["overrides", id, "lint"])),
];

const [MARKDOWN_FAMILY] = CORE_CODE_NAMESPACES;

const RULE_KEYS: ReadonlySet<string> = new Set(["default", ...MARKDOWN_RULE_LIST.map(({ key }) => key)]);

/**
 * The names in one config that are spelt as a markdown rule's and are none: in `[lint.markdown]`, in `[markdown.rules]` and
 * in each override, ids sorted. A rule's MD number is told the name to write. When the config names modules of its own
 * rules (`[markdown.custom_rules]`), any other name may be one of theirs, so only the numbers are reported.
 *
 * It is apart from {@link unknownFamilyKeys} because a plugin's definition is refused for what that one reports, and a
 * profile may name a rule that only a newer okfit has.
 *
 * @public
 */
export const unknownMarkdownRules = (
	config: Pick<OkfitConfig, "lint" | "markdown" | "overrides">,
): ReadonlyArray<UnknownLintKey> => {
	const mayBeCustom = Object.keys(config.markdown?.custom_rules ?? {}).length > 0;
	const namesIn = (
		{ lint, markdown }: Pick<OkfitConfig, "lint"> & { readonly markdown?: { readonly rules?: object } },
		at: ReadonlyArray<string>,
	): ReadonlyArray<UnknownLintKey> => {
		const problem = (
			path: ReadonlyArray<string>,
			name: string,
			spelt: (rule: MarkdownRule) => string,
		): ReadonlyArray<UnknownLintKey> => {
			if (RULE_KEYS.has(lintKeyFor(name))) return [];
			const numbered = numberedRule(name);
			if (numbered !== undefined)
				return [unknownAt([...at, ...path, name], `${numbered.name} is written "${spelt(numbered)}"`)];
			return mayBeCustom ? [] : [unknownAt([...at, ...path, name], "no markdown rule has this name")];
		};
		const levels = lint?.markdown;
		return [
			...Object.keys(isTable(levels) ? levels : {})
				// What no rule could be spelt as is in `unknownLintKeys`.
				.filter((key) => spellsCodeOf(MARKDOWN_FAMILY, key))
				.flatMap((key) => problem(["lint", "markdown"], key, (rule) => rule.key)),
			...Object.keys(markdown?.rules ?? {}).flatMap((name) =>
				problem(["markdown", "rules"], name, (rule) => rule.code.slice("markdown/".length)),
			),
		];
	};
	return [
		...namesIn(config, []),
		...Object.entries(config.overrides ?? {})
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.flatMap(([id, override]) => namesIn(override, ["overrides", id])),
	];
};
