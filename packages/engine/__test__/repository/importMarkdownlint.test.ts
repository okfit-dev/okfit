import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import type { MarkdownCode } from "@okfit/core";
import { CoreChecks, OkfitConfig, markdownSettingsAt } from "@okfit/core";
import { Effect, FileSystem, Result, Schema } from "effect";
import type { MarkdownImportError } from "../../src/index.js";
import { importMarkdownlint, markdownlintToToml } from "../../src/index.js";

const converted = (path: string, text: string): string => Result.getOrThrow(markdownlintToToml(path, text));
const refused = (path: string, text: string): MarkdownImportError => {
	const result = markdownlintToToml(path, text);
	if (Result.isSuccess(result)) throw new Error("expected a refusal");
	return result.failure;
};
const decode = (toml: string): OkfitConfig =>
	Schema.decodeUnknownSync(OkfitConfig)(Result.getOrThrow(Toml.parseResult(toml)));
const comments = (toml: string): ReadonlyArray<string> => toml.split("\n").filter((line) => line.startsWith("#"));
const MARKDOWN_CODES = CoreChecks.markdown.codes;
const levels = (config: OkfitConfig): Readonly<Record<string, string>> =>
	Object.fromEntries(MARKDOWN_CODES.map((code) => [code, OkfitConfig.severityFor(config, code as MarkdownCode)]));

/** This repository's own options file, as it was before okfit linted its Markdown. */
const OWN = `{
	// comments and trailing commas are JSONC's
	"$schema": "https://example.com/schema.json",
	"config": {
		"changeset-heading-hierarchy": false,
		"default": true,
		"MD001": true, "MD002": true, "MD006": true, "MD008": true, "MD013": false,
		"MD024": { "siblings_only": true },
		"MD033": { "allowed_elements": ["br", "details", "summary", "img", "sup", "sub"] },
		"MD043": false, "MD044": false, "MD057": true,
		"MD060": { "style": "compact" },
	},
	"customRules": ["@savvy-web/silk/changesets/markdownlint"],
	"fix": true,
	"gitignore": true,
	"globs": ["**/*.{md,mdx}"],
	"ignores": ["**/node_modules", "**/.cache", "**/CHANGELOG.md", "**/__test__/**/fixtures/**"],
	"noBanner": true,
	"overrides": [{ "combine": "merge", "config": { "MD025": false }, "filter": ["okf/**/index.md"] }],
}`;

const EQUIVALENT = `
[lint.markdown]
default = "error"
no_invisible_characters = "warn"
line_length = "off"
required_headings = "off"
proper_names = "off"
[markdown.rules.no-duplicate-heading]
siblings_only = true
[markdown.rules.no-inline-html]
allowed_elements = ["br", "details", "summary", "img", "sup", "sub"]
[markdown.rules.table-column-style]
style = "compact"
`;

describe("markdownlintToToml", () => {
	it("gives a markdownlint-cli2 options file the rules it had, and names every key it leaves behind", () => {
		const toml = converted(".markdownlint-cli2.jsonc", OWN);
		const config = decode(toml);
		const own = decode(EQUIVALENT);
		assert.deepStrictEqual(levels(config), levels(own));
		assert.deepStrictEqual(
			markdownSettingsAt(OkfitConfig.scopedMarkdownSettings(config)),
			markdownSettingsAt(OkfitConfig.scopedMarkdownSettings(own)),
		);
		assert.deepStrictEqual(config.markdown?.files, ["**/*.{md,mdx}"]);
		assert.deepStrictEqual(config.markdown?.exclude, [
			"**/node_modules/**",
			"**/.cache",
			"**/.cache/**",
			"**/CHANGELOG.md",
			"**/__test__/**/fixtures/**",
		]);
		const notes = comments(toml).join("\n");
		for (const dead of [
			"changeset-heading-hierarchy",
			"MD002",
			"MD006",
			"MD008",
			"MD057",
			"customRules",
			"overrides",
			"noBanner",
			"fix",
			"gitignore",
		]) {
			assert.include(notes, dead);
		}
		assert.notInclude(notes, "MD001");
		assert.notInclude(notes, "$schema");
	});

	it("reads a bare rule object: a name or an alias in any case, a severity, and the last key to win", () => {
		const config = decode(
			converted(
				".markdownlint.json",
				JSON.stringify({
					Default: false,
					"LINE-LENGTH": { line_length: 100, severity: "warning" },
					md040: true,
					MD001: true,
					"heading-increment": false,
					MD009: { enabled: false, br_spaces: 3 },
				}),
			),
		);
		const found = levels(config);
		assert.strictEqual(found["markdown/line-length"], "warning");
		assert.strictEqual(found["markdown/fenced-code-language"], "error");
		assert.strictEqual(found["markdown/heading-increment"], "off");
		assert.strictEqual(found["markdown/no-trailing-spaces"], "off");
		assert.strictEqual(found["markdown/no-hard-tabs"], "off");
		assert.strictEqual(found["markdown/no-invisible-characters"], "warning");
		assert.deepStrictEqual(markdownSettingsAt(OkfitConfig.scopedMarkdownSettings(config)).get("line-length"), {
			line_length: 100,
		});
		assert.isUndefined(config.markdown?.files);
	});

	it("turns every rule on when there is no default, as markdownlint does", () => {
		assert.strictEqual(levels(decode(converted("a.yaml", "MD013: false\n")))["markdown/no-hard-tabs"], "error");
		assert.strictEqual(levels(decode(converted("a.yml", "default: warning\n")))["markdown/no-hard-tabs"], "warning");
	});

	it("names a tag key and extends, and changes no rule for them", () => {
		const toml = converted("a.yaml", "extends: ./base.json\nheadings: false\nMD010: true\n");
		const notes = comments(toml).join("\n");
		assert.include(notes, "extends");
		assert.include(notes, "headings");
		assert.include(notes, "heading_increment");
		assert.strictEqual(levels(decode(toml))["markdown/heading-increment"], "error");
	});

	it("names a setting and a glob okfit would refuse, and prints a config that still decodes", () => {
		const toml = converted(
			".markdownlint-cli2.yaml",
			[
				"config:",
				"  MD013: {line_length: null, code_blocks: false}",
				"globs: ['../other/*.md', '#drafts/**', ':odd.md', './docs/*.md', 4]",
				"ignores: '*.md'",
			].join("\n"),
		);
		const config = decode(toml);
		assert.deepStrictEqual(config.markdown?.files, ["docs/*.md", "!drafts/**"].toReversed());
		assert.deepStrictEqual(config.markdown?.rules, { "line-length": { code_blocks: false } });
		const notes = comments(toml).join("\n");
		for (const left of ["line_length", "../other/*.md", ":odd.md", "ignores"]) assert.include(notes, left);
	});

	it("keeps text of the file on its own line and visible, in a comment and in a value", () => {
		const toml = converted(
			".markdownlint-cli2.json",
			JSON.stringify({
				"bad\n[profiles]\nallow_code = true": 1,
				config: { "x\r\u2028[lint]\u001b[31m\u202e": true, MD044: { names: ["a\u202eb\u2028\u{e0041}"] } },
				globs: ["a\u202e.md"],
			}).replaceAll("\u2028", "\\u2028"),
		);
		decode(toml);
		assert.deepStrictEqual(Object.keys(Result.getOrThrow(Toml.parseResult(toml)) as object).toSorted(), [
			"lint",
			"markdown",
		]);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters under test.
		assert.notMatch(toml, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u{e0000}-\u{e007f}]/u);
		assert.deepStrictEqual(decode(toml).markdown?.rules?.["proper-names"], { names: ["a\u202eb\u2028\u{e0041}"] });
	});

	for (const name of [".markdownlint-cli2.mjs", ".markdownlint-cli2.cjs", "rules.js", "rules.TS", "rules.mts"]) {
		it(`never runs ${name}`, () => {
			const error = refused(name, "throw new Error('ran')");
			assert.strictEqual(error.reason, "program");
			assert.include(error.message, "does not run");
		});
	}

	it("refuses text that is no options file, without repeating it", () => {
		for (const [path, text] of [
			["a.json", '{"secret-value": '],
			["a.jsonc", "[1]"],
			["a.yaml", "secret-value: [1"],
			["a.yaml", "secret-value"],
			[".markdownlintrc", ""],
		] as const) {
			const error = refused(path, text);
			assert.strictEqual(error.reason, "malformed");
			assert.notInclude(error.message, "secret-value");
		}
	});
});

describe("importMarkdownlint", () => {
	it.effect("reads the one file and writes nothing", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const dir = yield* fs.makeTempDirectoryScoped();
			yield* fs.writeFileString(`${dir}/.markdownlint.yaml`, "MD013: false\n");
			const toml = yield* importMarkdownlint(`${dir}/.markdownlint.yaml`);
			assert.strictEqual(levels(decode(toml))["markdown/line-length"], "off");
			assert.deepStrictEqual(yield* fs.readDirectory(dir), [".markdownlint.yaml"]);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("refuses a program before reading it, a missing file and one past the limit", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const dir = yield* fs.makeTempDirectoryScoped();
			const reasonOf = (file: string) => Effect.map(Effect.flip(importMarkdownlint(`${dir}/${file}`)), (e) => e.reason);
			assert.strictEqual(yield* reasonOf("not-there.mjs"), "program");
			assert.strictEqual(yield* reasonOf("not-there.json"), "unreadable");
			yield* fs.writeFileString(`${dir}/big.json`, `{"a": "${"x".repeat(1024 * 1024)}"}`);
			assert.strictEqual(yield* reasonOf("big.json"), "too-large");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
