import { assert, describe, it } from "@effect/vitest";
import type { ContextEnvelope, ContextPlugin } from "@okfit/engine";
import { contextEnvelope } from "@okfit/engine";
import { humanContext } from "../../src/render/context.js";

// The plugins in the text of `okfit context`: which ran, which did not and why, and which one gave a definition.

const LOCAL: ContextPlugin = {
	name: "local",
	origin: "path",
	declared_as: "tools/local.ts",
	version: null,
	description: null,
	state: "loaded",
	reason: null,
};
const RECIPES: ContextPlugin = {
	...LOCAL,
	name: "recipes",
	origin: "package",
	declared_as: "@acme/recipes",
	version: "1.2.0",
};
const REFUSED: ContextPlugin = { ...RECIPES, state: "refused", version: "9.9.9", reason: "it is not that version" };

/** The envelope of a project with three types and a tag of its own. */
const plain = (bundleRoot: string | null = "/repo/okf"): ContextEnvelope =>
	contextEnvelope({
		projectRoot: "/repo",
		bundleRoot,
		configPath: null,
		profile: null,
		profileRequested: null,
		indexPath: null,
		indexExists: false,
		config: { extensions: {}, types: { Dish: {}, Menu: {}, Own: {} }, tags: { quick: {} } },
		checks: [],
		configStates: [],
	});

const linesOf = (over: Partial<ContextEnvelope>, bundleRoot?: string | null): ReadonlyArray<string> =>
	humanContext({ ...plain(bundleRoot), ...over });

/** The lines of the block headed `heading`: the indented ones under it. */
const blockOf = (lines: ReadonlyArray<string>, heading: string): ReadonlyArray<string> => {
	const from = lines.indexOf(heading) + 1;
	const until = lines.findIndex((line, at) => at >= from && !line.startsWith("  "));
	return from === 0 ? [] : lines.slice(from, until === -1 ? undefined : until);
};

describe("the plugins of okfit context", () => {
	it("are one line each, with why under one that did not load", () => {
		const builtin: ContextPlugin = { ...LOCAL, name: "okfit", origin: "builtin", declared_as: null };
		const kept: ContextPlugin = { ...LOCAL, name: "zz", state: "retained", reason: "importing the module threw: no" };
		assert.deepStrictEqual(blockOf(linesOf({ plugins: [builtin, LOCAL, REFUSED, RECIPES, kept] }), "plugins:"), [
			"  okfit  loaded  built in",
			"  local  loaded  file tools/local.ts",
			"  recipes  NOT LOADED  package @acme/recipes, version 9.9.9",
			"    why: it is not that version",
			"  recipes  loaded  package @acme/recipes, version 1.2.0",
			"  zz  an earlier version runs  file tools/local.ts",
			"    why: importing the module threw: no",
		]);
		assert.notInclude(linesOf({}), "plugins:");
	});

	it("say what they are for under the line, before why an earlier version runs", () => {
		const described: ContextPlugin = { ...LOCAL, description: "The house\u202e rules." };
		const kept: ContextPlugin = {
			...described,
			name: "zz",
			state: "retained",
			reason: "importing the module threw: no",
		};
		assert.deepStrictEqual(blockOf(linesOf({ plugins: [described, kept, RECIPES] }), "plugins:"), [
			"  local  loaded  file tools/local.ts",
			"    description: The house rules.",
			"  zz  an earlier version runs  file tools/local.ts",
			"    description: The house rules.",
			"    why: importing the module threw: no",
			"  recipes  loaded  package @acme/recipes, version 1.2.0",
		]);
	});

	it("are listed for a project with no bundle of its own too", () => {
		assert.deepStrictEqual(blockOf(linesOf({ plugins: [LOCAL] }, null), "plugins:"), [
			"  local  loaded  file tools/local.ts",
		]);
	});

	it("name the one the profile is of, and say when the profile is missing because its plugin is", () => {
		const profileOf = (over: Partial<ContextEnvelope>) => linesOf(over).find((line) => line.startsWith("profile: "));
		assert.strictEqual(
			profileOf({ profile: "recipes/home", profile_plugin: "recipes", plugins: [RECIPES] }),
			"profile: recipes/home (plugin recipes)",
		);
		assert.strictEqual(
			profileOf({ profile_requested: "recipes/home", plugins: [REFUSED] }),
			"profile: (none) (requested recipes/home, whose plugin did not load)",
		);
		// control: the plugin is there and has no such profile
		assert.strictEqual(
			profileOf({ profile_requested: "recipes/other", plugins: [RECIPES] }),
			"profile: (none) (requested recipes/other, not loaded; see the config finding)",
		);
		assert.strictEqual(profileOf({ profile_requested: "none", plugins: [REFUSED] }), "profile: (none)");
	});

	it("are named beside a type, a tag and a style that is not of the profile's own", () => {
		const base = linesOf({});
		assert.includeMembers([...base], ["  Dish  ", "  Own  "]);
		const of = (origin: "plugin" | "project" | "both", plugin: string | null) => ({ origin, plugin });
		const {
			types: [dish, menu, own],
			tags: [quick],
		} = plain();
		if (dish === undefined || menu === undefined || own === undefined || quick === undefined) {
			throw new Error("expected three types and a tag");
		}
		const lines = linesOf({
			profile: "recipes/home",
			profile_plugin: "recipes",
			plugins: [LOCAL, RECIPES],
			types: [
				{ ...dish, ...of("plugin", "recipes") },
				{ ...menu, ...of("both", "local") },
				{ ...own, ...of("project", null) },
			],
			tags: [{ ...quick, ...of("both", "recipes") }],
			style: {
				name: "local/plain",
				description: null,
				limits: [],
				groups: [],
				rules: 1,
				lookup: "okfit style <rule>",
				...of("plugin", "local"),
			},
		});
		for (const line of [
			"  Dish  ",
			"  Menu   (from the plugin local, changed here)",
			"  Own   (this project's)",
			"  quick   (changed here)",
			"style: local/plain (from the plugin local)",
		]) {
			assert.include(lines, line);
		}
	});
});
