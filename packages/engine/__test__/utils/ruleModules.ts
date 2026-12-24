export { loadsOf, uniqueKey } from "./profileReload.js";

const count = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\n`;

/** A rule, as an object the kit's `LintRule.make` accepts, that reports each place that holds `word`. */
const rule = (name: string, word: string): string =>
	`{ names: ["${name}"], description: "No ${word}", tags: ["project"], check: ({ source, diagnostic }, report) => { for (const { index } of source.matchAll(/${word}/g)) report(diagnostic({ at: { offset: index, length: ${word.length} }, range: true })); } }`;

/** A module that counts its import and exports two rules: `no-bar` and `no-foo` (a namespace lists its exports by name). */
export const twoRules = (key: string): string =>
	`${count(key)}export const foo = ${rule("no-foo", "foo")};\nexport const bar = ${rule("no-bar", "bar")};\n`;

/** A module that counts its import and exports one rule named `name`. */
export const oneRule = (key: string, name: string, word = "foo"): string =>
	`${count(key)}export default ${rule(name, word)};\n`;

/** A module that counts its import and then throws. */
export const throwing = (key: string): string => `${count(key)}throw new Error("boom from the module");\n`;

/** A repository (a `.git` marker) with a bundle and one table of markdown rules, `house`, whose module is `rules/house.js`. */
export const ruleRepo = (
	module: string,
	options: { readonly config?: string; readonly allow?: string; readonly levels?: string } = {},
): Readonly<Record<string, string>> => ({
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": `[bundle]\npath = "okf"\n${options.allow ?? "[profiles]\nallow_code = true\n"}[markdown]\nfiles = ["docs/**/*.md"]\n[markdown.custom_rules.house]\nmodule = "rules/house.js"\nfiles = ["**/*.md"]\n${options.levels ?? '[lint.markdown]\nno_foo = "warn"\nno_bar = "error"\n'}${options.config ?? ""}`,
	"okf/index.md": "# Index\n",
	"okf/a.md": "---\ntype: Note\ntitle: A\ndescription: A.\n---\n\n# A\n\nfoo here\n",
	"docs/guide.md": "# Guide\n\nbar here\n",
	"rules/package.json": '{ "type": "module" }\n',
	"rules/house.js": module,
});
