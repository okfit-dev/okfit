import { assert, describe, it } from "@effect/vitest";
import { MARKDOWN_RULES, OkfitConfig } from "@okfit/core";
import { describeMarkdownRules } from "../../src/render/markdownRules.js";

const config = (rest: Partial<OkfitConfig>): OkfitConfig => ({ ...OkfitConfig.DEFAULTS, ...rest });

describe("describeMarkdownRules", () => {
	it("lists only okfit's own rule when the config turns none on", () => {
		assert.deepStrictEqual(describeMarkdownRules(config({})), [
			{
				code: "markdown/no-invisible-characters",
				key: "no_invisible_characters",
				name: null,
				description: "No invisible or look-alike characters",
				severity: "warning",
			},
		]);
	});

	it("lists every rule but the ones that are off, with the settings of each", () => {
		const rules = describeMarkdownRules(
			config({
				lint: { markdown: { default: "error", line_length: "off" } },
				markdown: { rules: { "no-inline-html": { allowed_elements: ["br"] }, "line-length": { line_length: 100 } } },
			}),
		);
		assert.strictEqual(rules.length, MARKDOWN_RULES.length - 1);
		assert.isUndefined(rules.find(({ code }) => code === "markdown/line-length"));
		assert.deepStrictEqual(
			rules.find(({ code }) => code === "markdown/no-inline-html"),
			{
				code: "markdown/no-inline-html",
				key: "no_inline_html",
				name: "MD033",
				description: "Inline HTML",
				severity: "error",
				settings: { allowed_elements: ["br"] },
			},
		);
	});

	it("lists a rule that only an override turns on, and says for which files", () => {
		const [rule] = describeMarkdownRules(
			config({
				overrides: {
					docs: {
						files: ["docs/**"],
						lint: { markdown: { line_length: "warn" } },
						markdown: { rules: { "line-length": { line_length: 80 } } },
					},
					nowhere: { lint: { markdown: { default: "error" } } },
				},
			}),
		);
		assert.strictEqual(rule?.code, "markdown/line-length");
		assert.strictEqual(rule?.severity, "off");
		assert.deepStrictEqual(rule?.overrides, [
			{ files: ["docs/**"], severity: "warning" },
			{ files: ["docs/**"], settings: { line_length: 80 } },
		]);
	});

	it("lists a rule of the project's own by the name the config gives it", () => {
		const rules = describeMarkdownRules(
			config({
				lint: { markdown: { house_style: "error" } },
				markdown: { custom_rules: { house: { module: "lint/house.js", files: ["**"] } } },
			}),
		);
		const own = rules.find(({ code }) => code === "markdown/house-style");
		assert.deepStrictEqual(own, {
			code: "markdown/house-style",
			key: "house_style",
			name: null,
			description: null,
			severity: "error",
		});
		assert.isUndefined(
			describeMarkdownRules(config({ lint: { markdown: { house_style: "error" } } })).find(
				({ code }) => code === own?.code,
			),
		);
	});
});
