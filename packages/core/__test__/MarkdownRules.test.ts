import { assert, describe, it } from "@effect/vitest";
import { unknownLintKeys, unknownMarkdownRules } from "../src/FamilyConfig.js";
import { unknownConfigKeys } from "../src/internal/checks/config.js";
import { MARKDOWN_RULES } from "../src/MarkdownRules.js";
import type { OkfitConfig } from "../src/OkfitConfig.js";

const config = (rest: Partial<OkfitConfig>): OkfitConfig => ({ extensions: {}, ...rest });

describe("MARKDOWN_RULES", () => {
	it("lists every rule once with its code, its key, markdownlint's name for it and what it asks", () => {
		assert.strictEqual(new Set(MARKDOWN_RULES.map(({ code }) => code)).size, MARKDOWN_RULES.length);
		const wrap = MARKDOWN_RULES.find(({ code }) => code === "markdown/line-length");
		assert.deepStrictEqual(wrap, {
			code: "markdown/line-length",
			key: "line_length",
			name: "MD013",
			description: "Line length",
		});
		const own = MARKDOWN_RULES.find(({ code }) => code === "markdown/no-invisible-characters");
		assert.isNull(own?.name);
		for (const { description } of MARKDOWN_RULES) assert.isAbove(description.length, 0);
	});
});

describe("a rule written by its MD number", () => {
	it("is told the name to write in [lint.markdown], in any letter case", () => {
		const [upper] = unknownLintKeys({ markdown: { MD013: "warn" } }, undefined);
		assert.strictEqual(upper?.message, 'Unknown config key "lint.markdown.MD013": MD013 is written "line_length"');
		const found = unknownMarkdownRules(config({ lint: { markdown: { md013: "warn" } } }));
		assert.deepStrictEqual(
			found.map(({ message }) => message),
			['Unknown config key "lint.markdown.md013": MD013 is written "line_length"'],
		);
	});

	it("is told the name to write in [markdown.rules] and in an override", () => {
		const found = unknownMarkdownRules(
			config({
				markdown: { rules: { md013: { line_length: 100 } } },
				overrides: { a: { files: ["x.md"], lint: { markdown: { md001: "off" } }, markdown: { rules: { md033: {} } } } },
			}),
		);
		assert.deepStrictEqual(
			found.map(({ message }) => message),
			[
				'Unknown config key "markdown.rules.md013": MD013 is written "line-length"',
				'Unknown config key "overrides.a.lint.markdown.md001": MD001 is written "heading_increment"',
				'Unknown config key "overrides.a.markdown.rules.md033": MD033 is written "no-inline-html"',
			],
		);
	});
});

describe("a name that is no rule", () => {
	const wrong = { lint: { markdown: { default: "warn", line_lenght: "off", line_length: "off" } } } as const;

	it("is an unknown key", () => {
		assert.deepStrictEqual(unknownConfigKeys(config(wrong), undefined), [
			'Unknown config key "lint.markdown.line_lenght": no markdown rule has this name',
		]);
	});

	it("may be a rule of the project's own when the config names a module of them", () => {
		const custom = { house: { module: "lint/house.js", files: ["docs/**"] } };
		assert.deepStrictEqual(unknownMarkdownRules(config({ ...wrong, markdown: { custom_rules: custom } })), []);
		const numbered = config({ lint: { markdown: { md013: "warn" } }, markdown: { custom_rules: custom } });
		assert.strictEqual(unknownMarkdownRules(numbered).length, 1);
	});
});
