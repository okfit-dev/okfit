import { LintTable, isTable } from "../LintTable.js";
import { PluginDeclaration } from "../PluginTable.js";
import { ShapeSection, ShapeTable } from "../Shape.js";
import { StyleDeclaration, StyleRules } from "../Style.js";

/** A raw TOML table: what a parser hands the config wire before any schema has judged it. */
interface RawTable {
	readonly [key: string]: unknown;
}

const PLAIN_KEY = /^[A-Za-z0-9_-]+$/u;

/** One key of a dotted path: a plain word as it is, anything else quoted, so `lint."a.b"` stays one path. */
export const pathKey = (key: string): string => (PLAIN_KEY.test(key) ? key : JSON.stringify(key));

/**
 * The raw path a key of the `unknownPathsOf` record names, the inverse of its quoting: `lint.brokn_links` is
 * `["lint", "brokn_links"]` and `lint."a.b"` is `["lint", "a.b"]`.
 *
 * @internal
 */
export const unknownPathSource = (key: string): ReadonlyArray<string> => {
	const path: Array<string> = [];
	let at = 0;
	while (at <= key.length) {
		let end: number;
		if (key[at] === '"') {
			end = at + 1;
			while (end < key.length && key[end] !== '"') end += key[end] === "\\" ? 2 : 1;
			path.push(JSON.parse(key.slice(at, end + 1)) as string);
			end += 1;
		} else {
			const dot = key.indexOf(".", at);
			end = dot < 0 ? key.length : dot;
			path.push(key.slice(at, end));
		}
		at = end + 1;
	}
	return path;
};

/**
 * Whether a `[lint]` entry is no key okfit knows: a value that is no table and no core key. A table is a
 * `[lint.<namespace>]`, and a core key is a level. The wire drops a stray, and `unknownPathsOf` names it.
 */
export const isLintStray = (key: string, value: unknown): boolean =>
	!Object.hasOwn(LintTable.fields, key) && !isTable(value);

/** The paths a walker finds ignored under one known table of the raw document, in file order. */
type Walker = (raw: RawTable) => ReadonlyArray<string>;

/** The strays of the `lint` table of `raw`, each path under `at`: the root's (`""`) or an override's. */
const lintStraysAt = (raw: RawTable, at: string): ReadonlyArray<string> =>
	isTable(raw.lint)
		? Object.entries(raw.lint as RawTable)
				.filter(([key, value]) => isLintStray(key, value))
				.map(([key]) => `${at}lint.${pathKey(key)}`)
		: [];

const lintStrays: Walker = (raw) => lintStraysAt(raw, "");

/** The keys of the `markdown` table of `raw` that are none of `known`, each path under `at`. */
const markdownStraysAt = (raw: RawTable, at: string, known: ReadonlyArray<string>): ReadonlyArray<string> =>
	isTable(raw.markdown)
		? Object.keys(raw.markdown as RawTable)
				.filter((key) => !known.includes(key))
				.map((key) => `${at}markdown.${pathKey(key)}`)
		: [];

/** The keys of each `[markdown.custom_rules.<id>]` table that are neither `module` nor `files`. */
const customRuleStrays = (markdown: unknown): ReadonlyArray<string> => {
	const modules = isTable(markdown) ? (markdown as RawTable).custom_rules : undefined;
	return isTable(modules)
		? Object.entries(modules as RawTable).flatMap(([id, table]) =>
				isTable(table)
					? Object.keys(table as RawTable)
							.filter((key) => key !== "module" && key !== "files")
							.map((key) => `markdown.custom_rules.${pathKey(id)}.${pathKey(key)}`)
					: [],
			)
		: [];
};

const markdownStrays: Walker = (raw) => [
	...markdownStraysAt(raw, "", ["rules", "files", "exclude", "custom_rules"]),
	...customRuleStrays(raw.markdown),
];

/** The keys an `[overrides.<id>]` table reads. */
const OVERRIDE_KEYS: ReadonlySet<string> = new Set(["files", "kinds", "lint", "markdown"]);

/**
 * What each `[overrides.<id>]` table holds that okfit does not read: its own keys, then its `lint`'s, then its
 * `markdown`'s.
 */
const overrideStrays: Walker = (raw) =>
	isTable(raw.overrides)
		? Object.entries(raw.overrides as RawTable).flatMap(([id, override]) => {
				if (!isTable(override)) return [];
				const table = override as RawTable;
				const at = `overrides.${pathKey(id)}.`;
				return [
					...Object.keys(table)
						.filter((key) => !OVERRIDE_KEYS.has(key))
						.map((key) => `${at}${pathKey(key)}`),
					...lintStraysAt(table, at),
					...markdownStraysAt(table, at, ["rules"]),
				];
			})
		: [];

/**
 * What a `[profiles]` table, a form no longer read, holds beside `allow_code`, or the table itself when it holds nothing:
 * named, so a misspelt switch is not silent. `replacedOf` answers for `allow_code`.
 */
const profilesStrays: Walker = (raw) => {
	if (!Object.hasOwn(raw, "profiles")) return [];
	const keys = isTable(raw.profiles) ? Object.keys(raw.profiles as RawTable) : [];
	return keys.length === 0
		? ["profiles"]
		: keys.filter((key) => key !== "allow_code").map((key) => `profiles.${pathKey(key)}`);
};

/**
 * The keys a `[checkouts.<name>]` table reads. A test holds this list to the keys the published schema declares, so a key
 * added to the schema and not here fails there rather than being reported as a stray.
 */
export const CHECKOUT_KEYS: ReadonlyArray<string> = [
	"repo",
	"path",
	"kind",
	"branch",
	"url",
	"bundles",
	"access",
	"trusted",
	"private",
	"purpose",
	"layout",
	"start_here",
];

/** The keys of each `[checkouts.<name>]` table that okfit does not read: ignored, and named, so a misspelt `trusted` is not silent. */
const checkoutStrays: Walker = (raw) =>
	isTable(raw.checkouts)
		? Object.entries(raw.checkouts as RawTable).flatMap(([name, checkout]) =>
				isTable(checkout)
					? Object.keys(checkout as RawTable)
							.filter((key) => !CHECKOUT_KEYS.includes(key))
							.map((key) => `checkouts.${pathKey(name)}.${pathKey(key)}`)
					: [],
			)
		: [];

/**
 * The keys of each `[types.<Name>.shape]` table, and of each of its `sections`, that the schema does not declare. A
 * misspelt table is named as the table, with nothing under it. `shape = false` and any value that is no table have none.
 */
const shapeStrays: Walker = (raw) =>
	isTable(raw.types)
		? Object.entries(raw.types as RawTable).flatMap(([name, type]) => {
				const shape = isTable(type) ? (type as RawTable).shape : undefined;
				if (!isTable(shape)) return [];
				const at = `types.${pathKey(name)}.shape`;
				return Object.entries(shape as RawTable).flatMap(([key, value]) => {
					if (!Object.hasOwn(ShapeTable.fields, key)) return [`${at}.${pathKey(key)}`];
					if (key !== "sections" || !isTable(value)) return [];
					return Object.entries(value as RawTable).flatMap(([id, section]) =>
						isTable(section)
							? Object.keys(section as RawTable)
									.filter((field) => !Object.hasOwn(ShapeSection.fields, field))
									.map((field) => `${at}.sections.${pathKey(id)}.${pathKey(field)}`)
							: [],
					);
				});
			})
		: [];

/** The keys of the table `value` that `known` does not have, each path under `at`; none for what is no table. */
const strayKeys = (value: unknown, known: object, at: string): ReadonlyArray<string> =>
	isTable(value)
		? Object.keys(value as RawTable)
				.filter((key) => !Object.hasOwn(known, key))
				.map((key) => `${at}.${pathKey(key)}`)
		: [];

/** The keys of each `[styles.<name>]` table, of its `rules` and of each rule and phrase that the schema does not declare. */
const styleStrays: Walker = (raw) =>
	isTable(raw.styles)
		? Object.entries(raw.styles as RawTable).flatMap(([name, style]) => {
				const at = `styles.${pathKey(name)}`;
				const rules = isTable(style) ? (style as RawTable).rules : undefined;
				return [
					...strayKeys(style, StyleDeclaration.fields, at),
					...strayKeys(rules, StyleRules.fields, `${at}.rules`),
					...Object.entries(StyleRules.fields).flatMap(([id, { schema }]) => {
						const rule = isTable(rules) ? (rules as RawTable)[id] : undefined;
						const phrases = isTable(rule) ? (rule as RawTable).phrases : undefined;
						return [
							...strayKeys(rule, schema.fields, `${at}.rules.${id}`),
							...(id === "avoid" && isTable(phrases)
								? Object.entries(phrases as RawTable).flatMap(([phrase, entry]) =>
										strayKeys(entry, { use: true }, `${at}.rules.avoid.phrases.${pathKey(phrase)}`),
									)
								: []),
						];
					}),
				];
			})
		: [];

/** The keys of each `[plugins.<name>]` table that the schema does not declare. */
const pluginStrays: Walker = (raw) =>
	isTable(raw.plugins)
		? Object.entries(raw.plugins as RawTable).flatMap(([name, plugin]) =>
				strayKeys(plugin, PluginDeclaration.fields, `plugins.${pathKey(name)}`),
			)
		: [];

/**
 * The walkers, one per known table that ignores a key it does not know. A table that gains one adds it here: the wire,
 * the local overlay and every other reader of a raw document then agree on what was ignored.
 */
const WALKERS: ReadonlyArray<Walker> = [
	lintStrays,
	markdownStrays,
	overrideStrays,
	profilesStrays,
	pluginStrays,
	checkoutStrays,
	shapeStrays,
	styleStrays,
];

/**
 * The dotted paths of the keys under a known table of the raw config document that okfit ignores, as a record keyed by
 * path (`lint.brokn_links`), so the config merge unions the layers' records with no code of its own. Empty for a value
 * that is no table. The one walker: the config wire calls it once per decode. The local overlay reads each key back
 * through `unknownPathSource` to attribute it to a file.
 *
 * @internal
 */
export const unknownPathsOf = (raw: unknown): Record<string, true> => {
	const found: Record<string, true> = {};
	if (!isTable(raw)) return found;
	for (const walker of WALKERS) {
		for (const path of walker(raw as RawTable)) found[path] = true;
	}
	return found;
};

/** What a config still says in a form okfit no longer reads (`OkfitConfig.replaced`). */
export interface ReplacedKeys {
	/** What a `[bundle.profile]` table named. */
	readonly profile?: { readonly path?: string; readonly package?: string };
	/** `[profiles] allow_code`; any value but `true` reads as `false`, so a mistyped refusal still refuses. */
	readonly allow_code?: boolean;
}

/** The {@link ReplacedKeys} of the raw config document; `undefined` when it has none. Total: no value in an old table is an error. */
export const replacedOf = (raw: unknown): ReplacedKeys | undefined => {
	if (!isTable(raw)) return undefined;
	const { bundle, profiles } = raw as RawTable;
	const profile = isTable(bundle) ? (bundle as RawTable).profile : undefined;
	const named = isTable(profile) ? (profile as RawTable) : undefined;
	const switched = isTable(profiles) && Object.hasOwn(profiles as RawTable, "allow_code");
	if (named === undefined && !switched) return undefined;
	return {
		...(named === undefined
			? {}
			: {
					profile: {
						...(typeof named.path === "string" ? { path: named.path } : {}),
						...(typeof named.package === "string" ? { package: named.package } : {}),
					},
				}),
		...(switched ? { allow_code: (profiles as RawTable).allow_code === true } : {}),
	};
};
