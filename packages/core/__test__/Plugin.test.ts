import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";
import type { AnyCheck } from "../src/Check.js";
import { ProfileFacts } from "../src/Facts.js";
import type { PluginApi, PluginDefinition, PluginProblem } from "../src/Plugin.js";
import { Plugin } from "../src/Plugin.js";
import type { ProfileApi } from "../src/Profile.js";
import { Profile } from "../src/Profile.js";

/** The design's `recipes` plugin, as `definePlugin` gives it. */
const recipes = {
	contract: 1,
	name: "recipes",
	description: "A collection of recipes.",
	types: { Recipe: { description: "One dish.", required: ["serves"] } },
	codes: { "unused-ingredient": { description: "An ingredient no step uses.", default: "warn" } },
	profiles: {
		cookbook: { description: "A cookbook.", concepts: { required: ["title", "description"] } },
	},
	checks: (): ReadonlyArray<AnyCheck> => [],
};

const failuresOf = (input: unknown, options?: { readonly builtin?: boolean }): ReadonlyArray<PluginProblem> => {
	const result = Plugin.decode(input, options);
	return Result.isFailure(result) ? result.failure : [];
};

/** The problems of `input`, as `path: message` lines. */
const problemsOf = (input: unknown, options?: { readonly builtin?: boolean }): ReadonlyArray<string> =>
	failuresOf(input, options).map(({ path, message }) => `${path.join(".")}: ${message}`);

const decoded = (input: unknown, options?: { readonly builtin?: boolean }): PluginDefinition =>
	Result.getOrThrowWith(
		Plugin.decode(input, options),
		(problems) => new Error(problems.map(({ path, message }) => `${path.join(".")}: ${message}`).join("\n")),
	);

/** Asserts that `input` has exactly one problem, at `path`, whose message holds each of `words`. */
const onlyProblem = (input: unknown, path: string, ...words: ReadonlyArray<string>): void => {
	const problems = problemsOf(input);
	assert.strictEqual(problems.length, 1, problems.join("\n"));
	assert.isTrue(problems[0]?.startsWith(`${path}: `), problems[0]);
	for (const word of words) assert.include(problems[0], word);
};

describe("Plugin.decode", () => {
	it("decodes the design's recipes example, and keeps every part of it", () => {
		const plugin = decoded(recipes);
		assert.deepStrictEqual<unknown>(plugin, recipes);
		assert.strictEqual(plugin.checks, recipes.checks);
	});

	it("needs only a name and a contract", () => {
		assert.deepStrictEqual<unknown>(decoded({ contract: 1, name: "tiny" }), { contract: 1, name: "tiny" });
	});

	it("takes everything a profile may hold", () => {
		const input = {
			...recipes,
			tags: { vegan: { description: "No animal products." } },
			styles: { plain: { rules: { "sentence-length": { max_words: 30 } } } },
			profiles: {
				cookbook: {
					types: ["Recipe"],
					tags: ["vegan"],
					concepts: { required: ["title"], tags: { required: [] } },
					bundle: { non_concepts: ["**/README.md"] },
					lint: { status_missing: "warn", recipes: { unused_ingredient: "off" }, markdown: { default: "warn" } },
					markdown: { rules: { "line-length": { line_length: 80 } } },
					overrides: { drafts: { files: ["okf/drafts/**"], lint: { status_missing: "off" } } },
					layout: { directories: [{ directory: "recipes", type: "Recipe" }] },
					docs_presets: [
						{
							name: "site",
							description: "A site.",
							additive: true,
							surfaces: [{ file: "surfaces/site.md", frontmatter: { type: "Surface" }, body: "# site\n" }],
						},
					],
				},
			},
		};
		assert.deepStrictEqual<unknown>(decoded(input), input);
	});

	it("refuses what is no definition at all", () => {
		for (const value of [undefined, null, "recipes", 1, [], () => ({})]) {
			assert.isAbove(problemsOf(value).length, 0, String(value));
		}
	});

	it("names an unknown key at each level, with its path", () => {
		onlyProblem({ ...recipes, type: {} }, "type");
		onlyProblem({ ...recipes, types: { Recipe: { descripton: "x" } } }, "types.Recipe.descripton");
		onlyProblem({ ...recipes, codes: { a: { description: "x", default: "warn", legacey: true } } }, "codes.a.legacey");
		onlyProblem({ ...recipes, profiles: { cookbook: { concept: {} } } }, "profiles.cookbook.concept");
		onlyProblem({ ...recipes, profiles: { cookbook: { bundle: { path: "okf" } } } }, "profiles.cookbook.bundle.path");
		onlyProblem(
			{ ...recipes, profiles: { cookbook: { markdown: { files: ["*.md"] } } } },
			"profiles.cookbook.markdown.files",
		);
	});

	it("lists the keys allowed where an unknown one is", () => {
		const styles = { friendly: { avoid: { utilise: "use" } } };
		onlyProblem({ ...recipes, styles }, "styles.friendly.avoid", "Unknown key", '"description"', '"rules"');
		const codes = { a: { description: "x", default: "warn", legacey: true } };
		onlyProblem({ ...recipes, codes }, "codes.a.legacey", '"description"', '"default"');
		onlyProblem({ ...recipes, types: { Recipe: { require: [] } } }, "types.Recipe.require", '"required"', '"fields"');
		onlyProblem({ ...recipes, profiles: { cookbook: { concept: {} } } }, "profiles.cookbook.concept", '"concepts"');
	});

	it("says that lint, and every other key of a profile, belongs in one", () => {
		onlyProblem({ ...recipes, lint: { status_missing: "warn" } }, "lint", "profiles.<name>.lint");
		for (const key of ["concepts", "bundle", "markdown", "overrides", "layout", "docs_presets"]) {
			onlyProblem({ ...recipes, [key]: {} }, key, `profiles.<name>.${key}`);
		}
	});

	it("refuses a profile that lists a type or a tag the plugin does not define", () => {
		onlyProblem(
			{ ...recipes, profiles: { cookbook: { types: ["Recipe", "Menu"] } } },
			"profiles.cookbook.types.1",
			'"Menu"',
			"does not define",
		);
		onlyProblem({ ...recipes, profiles: { cookbook: { tags: ["vegan"] } } }, "profiles.cookbook.tags.0", '"vegan"');
	});

	it("refuses checks that are no function", () => {
		for (const checks of [[], {}, "./checks.js", null]) onlyProblem({ ...recipes, checks }, "checks", "function");
	});

	it("refuses a code that is a core code, and a level that is none", () => {
		onlyProblem(
			{ ...recipes, codes: { "broken-links": { description: "x", default: "warn" } } },
			"codes.broken-links",
			"core code",
		);
		onlyProblem({ ...recipes, codes: { a: { description: "x", default: "loud" } } }, "codes.a.default");
		onlyProblem({ ...recipes, codes: { default: { description: "x", default: "warn" } } }, "codes.default");
	});

	it("holds a profile's lint, in [lint] and in an override, to what a profile may set", () => {
		for (const [at, profile] of [
			["profiles.cookbook.lint", (lint: object) => ({ lint })],
			["profiles.cookbook.overrides.a.lint", (lint: object) => ({ overrides: { a: { files: ["a.md"], lint } } })],
		] as const) {
			const withLint = (lint: object) => ({ ...recipes, profiles: { cookbook: profile(lint) } });
			assert.deepStrictEqual(problemsOf(withLint({ recipes: { unused_ingredient: "off" } })), []);
			onlyProblem(withLint({ verified_drift: "off" }), `${at}.verified_drift`, "verified-drift");
			onlyProblem(withLint({ recpes: { unused_ingredient: "off" } }), `${at}.recpes`);
			onlyProblem(withLint({ recipes: { unused_ingredeint: "off" } }), `${at}.recipes.unused_ingredeint`);
			onlyProblem(withLint({ brokn_links: "off" }), `${at}.brokn_links`);
		}
	});

	it("refuses an override that selects nothing", () => {
		onlyProblem(
			{ ...recipes, profiles: { cookbook: { overrides: { a: {} } } } },
			"profiles.cookbook.overrides.a",
			"selects nothing",
		);
	});

	it("reports every problem at once, those a schema finds and those across tables", () => {
		const problems = problemsOf({
			name: "Recipes",
			lint: {},
			type: {},
			codes: { "broken-links": { description: "x" }, "Bad Name": { description: "x", default: "warn" } },
			profiles: {
				cookbook: { types: ["Menu"], lint: { verified_drift: "off" }, layuot: {} },
				None: {},
			},
			checks: 1,
		});
		const paths = problems.map((line) => line.slice(0, line.indexOf(": ")));
		for (const path of [
			"contract",
			"name",
			"lint",
			"type",
			"codes.broken-links",
			"codes.broken-links.default",
			"codes.Bad Name",
			"profiles.cookbook.types.0",
			"profiles.cookbook.lint.verified_drift",
			"profiles.cookbook.layuot",
			"profiles.None",
			"checks",
		]) {
			assert.include(paths, path, problems.join("\n"));
		}
		assert.strictEqual(new Set(paths).size, paths.length, "one problem for each path");
	});
});

describe("Plugin.decode, the contract", () => {
	it("says that a definition with none was not made with definePlugin", () => {
		const { contract: _, ...bare } = recipes;
		onlyProblem(bare, "contract", "definePlugin");
		assert.strictEqual(failuresOf(bare)[0]?.kind, "invalid");
	});

	it("refuses one this okfit does not support, and judges nothing else of it", () => {
		const problems = failuresOf({ name: 3, contract: 2, rules: [], types: "a later shape" });
		assert.deepStrictEqual(problems, [
			{
				kind: "contract-unsupported",
				path: ["contract"],
				message: "the plugin was written for contract 2; this okfit supports 1",
			},
		]);
	});

	it("refuses a contract that is no major", () => {
		for (const contract of [0, 1.5, "1", null]) {
			const [problem, ...rest] = failuresOf({ ...recipes, contract });
			assert.deepStrictEqual(rest, []);
			assert.deepStrictEqual(problem?.path, ["contract"]);
			assert.strictEqual(problem?.kind, "invalid");
		}
	});

	it("is the contract profiles have", () => {
		assert.deepStrictEqual(Plugin.CONTRACT, { current: 1, supported: [1, 1] });
		assert.strictEqual(Plugin.CONTRACT, Profile.CONTRACT);
	});
});

describe("Plugin.decode, names", () => {
	it("refuses a name that is not one, and each reserved name", () => {
		for (const name of ["Recipes", "r", "has/slash", "@okfit/recipes", "a".repeat(33), 7]) {
			onlyProblem({ contract: 1, name }, "name");
		}
		for (const name of ["none", "stale", "core", "markdown", "profile", "okfit"]) {
			onlyProblem({ contract: 1, name }, "name", `"${name}"`);
		}
	});

	it("lets only a built-in plugin be okfit, and reserves the other names from it too", () => {
		assert.strictEqual(decoded({ contract: 1, name: "okfit" }, { builtin: true }).name, "okfit");
		assert.strictEqual(decoded(recipes, { builtin: true }).name, "recipes");
		assert.strictEqual(problemsOf({ contract: 1, name: "core" }, { builtin: true }).length, 1);
		// Its own codes are set in its own lint table, as any plugin's are.
		const own = {
			contract: 1,
			name: "okfit",
			codes: { drift: { description: "x", default: "warn" } },
			profiles: { base: { lint: { okfit: { drift: "off" } } } },
		};
		assert.deepStrictEqual(problemsOf(own, { builtin: true }), []);
	});

	it("refuses a profile name that a config could not write, none among them", () => {
		for (const name of ["Cookbook", "a/b", ""])
			onlyProblem({ contract: 1, name: "recipes", profiles: { [name]: {} } }, `profiles.${name}`);
		onlyProblem({ contract: 1, name: "recipes", profiles: { none: {} } }, "profiles.none", "none");
	});

	it("takes a plugin, a type and a profile named constructor, and reads no inherited one", () => {
		const odd = {
			contract: 1,
			name: "constructor",
			types: { constructor: { description: "x" } },
			tags: { constructor: {} },
			profiles: { constructor: { types: ["constructor"], tags: ["constructor"] } },
		};
		assert.deepStrictEqual<unknown>(decoded(odd), odd);
		for (const name of ["constructor", "toString", "__proto__"]) {
			onlyProblem({ contract: 1, name: "tiny", profiles: { a: { types: [name] } } }, "profiles.a.types.0", name);
		}
		onlyProblem(
			{ contract: 1, name: "tiny", codes: { constructor: { description: "x", default: "warn" } } },
			"codes.constructor",
		);
	});

	it("keeps an own __proto__ key as a name, and changes no prototype", () => {
		const types = JSON.parse('{ "__proto__": { "description": "x" } }') as object;
		const plugin = decoded({ contract: 1, name: "tiny", types, profiles: { a: { types: ["__proto__"] } } });
		assert.deepStrictEqual(Object.keys(plugin.types ?? {}), ["__proto__"]);
		assert.isUndefined((plugin.types as { description?: string }).description);
	});
});

describe("Plugin.decode over hostile values", () => {
	it("answers a problem for a definition that throws while it is read", () => {
		const getter = Object.defineProperty({ contract: 1, name: "tiny" }, "types", {
			enumerable: true,
			get: () => {
				throw new Error("no types today");
			},
		});
		onlyProblem(getter, "", "no types today");
		const proxy = new Proxy({}, { get: () => assert.fail("trapped"), ownKeys: () => assert.fail("trapped") });
		assert.strictEqual(problemsOf(proxy).length, 1);
		const unprintable = new Proxy(
			{},
			{
				get: () => {
					throw Object.create(null);
				},
			},
		);
		assert.strictEqual(problemsOf(unprintable).length, 1);
	});
});

/** Every member of what okfit passes to `checks`, held to the type as well: the maintainer froze this list. */
const MEMBERS: Readonly<Record<keyof PluginApi, true>> = {
	contract: true,
	Check: true,
	Facts: true,
	Diagnostic: true,
	DiagnosticRange: true,
	DiagnosticFix: true,
	Effect: true,
	Path: true,
	Digest: true,
};

describe("PluginApi", () => {
	it("is the one definition a profile's register is typed with, nine members and the fifteen facts", () => {
		assert.lengthOf(Object.keys(MEMBERS), 9);
		const facts: PluginApi["Facts"] = ProfileFacts;
		assert.lengthOf(Object.keys(facts), 15);
		const same: [PluginApi, ProfileApi] extends [ProfileApi, PluginApi] ? true : false = true;
		assert.isTrue(same);
	});
});
