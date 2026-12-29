import { assert, describe, it } from "@effect/vitest";
import type { PluginDeclaration } from "@okfit/core";
import type { PluginGate } from "../../src/plugins/gate.js";
import { pluginRequestFor, pluginRun } from "../../src/plugins/gate.js";

const OPEN: PluginGate = { off: undefined, within: [], trusted: [], nested: undefined };

const because = (gate: Partial<PluginGate>): string => {
	const answer = pluginRun({ ...OPEN, ...gate });
	return answer.run ? "it runs" : `${answer.because}; ${answer.remedy ?? "no remedy"}`;
};

describe("pluginRun", () => {
	it("runs the plugins of the project's own config: declaring one is all it takes", () => {
		assert.deepStrictEqual(pluginRun(OPEN), { run: true });
	});

	it("runs none while they are off for the project, before it looks at anything else", () => {
		assert.strictEqual(because({ off: "the switch is off" }), "the switch is off; no remedy");
		assert.strictEqual(
			because({ off: "the switch is off", within: ["a"], nested: "b" }),
			"the switch is off; no remedy",
		);
	});

	it("runs those of a bundle in a checkout only when every checkout that holds it is trusted", () => {
		assert.strictEqual(because({ within: ["outer", "inner"], trusted: ["inner", "outer"] }), "it runs");
		assert.include(because({ within: ["outer", "inner"], trusted: ["inner"] }), '"outer" is not trusted');
		assert.include(because({ within: ["outer", "inner"], trusted: ["outer"] }), "on [checkouts.inner]");
	});

	it("runs none of a nested repository that no declared checkout holds", () => {
		assert.include(because({ nested: "clone" }), "nested git repository (clone)");
		// A declared checkout is a repository of its own too, and its own setting decides.
		assert.strictEqual(because({ within: ["a"], trusted: ["a"], nested: "a" }), "it runs");
	});
});

describe("pluginRequestFor, a plugin of a bundle in a repository the project does not trust", () => {
	const PROJECT = { projectRoot: "/project", confineRoot: "/project", run: true } as const;
	const THEIRS = {
		projectRoot: "/project/ss",
		confineRoot: "/project/ss",
		run: false,
		because: 'the checkout "ss" is not trusted',
		remedy: "set trusted = true on [checkouts.ss]",
	} as const;
	const package_ = { package: "okfit-recipes", version: "1.2.0" };
	const requestOf = (declaration: PluginDeclaration, project: Readonly<Record<string, PluginDeclaration>>) =>
		pluginRequestFor("recipes", declaration, THEIRS, { declared: project, scope: PROJECT });
	const scopeOf = (...args: Parameters<typeof requestOf>) => requestOf(...args).scope;

	it("is the project's own copy when the project declares the same name, package and version", () => {
		assert.strictEqual(scopeOf({ ...package_, types: ["Recipe"] }, { recipes: { ...package_, tags: [] } }), PROJECT);
		assert.strictEqual(scopeOf({ package: "p" }, { recipes: { package: "p" } }), PROJECT);
	});

	it("is asked for in the project's words, its registry or none included, and only `types` and `tags` are the bundle's", () => {
		const [ours, theirs] = ["https://ours.example.com", "https://theirs.example.com"];
		const own = { ...package_, types: ["Dish"], tags: ["vegan"] };
		const lists = { types: ["Recipe"] };
		for (const [project, bundle] of [
			[own, { ...package_, ...lists, registry: theirs }],
			[
				{ ...own, registry: ours },
				{ ...package_, ...lists },
			],
			[
				{ ...own, registry: ours },
				{ ...package_, ...lists, registry: theirs },
			],
		] as const) {
			const { registry } = { registry: undefined, ...project };
			assert.deepStrictEqual(requestOf(bundle, { recipes: project }).declaration, {
				...package_,
				...(registry === undefined ? {} : { registry }),
				...lists,
			});
		}
	});

	it("is not loaded when any of the three differs, and both remedies are told", () => {
		for (const project of [
			{},
			{ other: package_ },
			{ recipes: { ...package_, version: "1.2.1" } },
			{ recipes: { package: "okfit-recipes" } },
			{ recipes: { ...package_, package: "okfit-cooking" } },
			{ recipes: { path: "tools/recipes.js" } },
		]) {
			const scope = scopeOf(package_, project);
			assert.isFalse(scope.run);
			assert.include(scope.because ?? "", '[plugins.recipes] with package = "okfit-recipes" and version = "1.2.0"');
			assert.include(scope.because ?? "", "set trusted = true on [checkouts.ss]");
		}
	});

	it("never shares a plugin declared by path, in the same words or not", () => {
		const scope = scopeOf({ path: "tools/recipes.js" }, { recipes: { path: "tools/recipes.js" } });
		assert.isFalse(scope.run);
		assert.include(scope.because ?? "", "set trusted = true on [checkouts.ss]");
		assert.notInclude(scope.because ?? "", "[plugins.recipes]");
	});

	it("shares nothing while plugins are off, and leaves a scope that runs as it is", () => {
		const off = { ...THEIRS, because: "the switch is off", remedy: undefined };
		const project = { declared: { recipes: package_ }, scope: PROJECT };
		assert.deepStrictEqual(pluginRequestFor("recipes", package_, off, project), { declaration: package_, scope: off });
		const trusted = { ...THEIRS, run: true };
		const theirs = { ...package_, registry: "https://theirs.example.com" };
		assert.deepStrictEqual(pluginRequestFor("recipes", theirs, trusted, project), {
			declaration: theirs,
			scope: trusted,
		});
	});

	it("reads the project's own entry alone", () => {
		assert.isFalse(
			pluginRequestFor("constructor", { package: "p" }, THEIRS, { declared: {}, scope: PROJECT }).scope.run,
		);
	});
});
