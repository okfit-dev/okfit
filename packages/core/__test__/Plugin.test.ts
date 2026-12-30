import { assert, describe, it } from "@effect/vitest";
import { Effect, Path, Result } from "effect";
import { Digest } from "effect/crypto";
import type { AnyCheck } from "../src/Check.js";
import { Check } from "../src/Check.js";
import { Diagnostic, DiagnosticRange } from "../src/Diagnostic.js";
import { DiagnosticFix } from "../src/DiagnosticFix.js";
import { Facts, ProfileFacts } from "../src/Facts.js";
import { LintTable } from "../src/LintTable.js";
import type { PluginApi, PluginDefinition, PluginProblem } from "../src/Plugin.js";
import { Plugin } from "../src/Plugin.js";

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

/** Every field a style may have, as a plugin writes them. */
const styles = {
	style_groups: { tone: { title: "Tone", description: "How it sounds." } },
	style_rules: {
		short: { title: "Short", guidance: "Be brief.", check: { kind: "sentence-length", max_words: 30 } },
		asides: {
			title: "Asides",
			guidance: "Leave asides out.",
			group: "tone",
			level: "info",
			why: "An aside breaks the line of thought.",
			examples: [{ bad: "It is (see below) so.", good: "It is so." }],
			related: ["short"],
			contrasts: ["okfit/simply"],
			check: { kind: "pattern", patterns: [{ find: /\(see below\)/giu, say: "an aside" }] },
		},
		use: {
			title: "use",
			guidance: "Write use.",
			check: { kind: "word", word: "use", replaces: { utilize: "report", leverage: "advise" } },
		},
	},
	styles: {
		friendly: { description: "Friendly.", extends: "okfit/plain", rules: { short: { level: "warn" }, asides: true } },
	},
	style_graph: (_api: unknown, graph: unknown) => graph,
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
			...styles,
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

	it("refuses a profile that selects a style: a bundle does", () => {
		onlyProblem(
			{ ...recipes, profiles: { cookbook: { bundle: { style: "friendly" } } } },
			"profiles.cookbook.bundle.style",
		);
	});

	it("lists the keys allowed where an unknown one is", () => {
		const friendly = { friendly: { avoid: { utilise: "use" } } };
		onlyProblem({ ...recipes, styles: friendly }, "styles.friendly.avoid", "Unknown key", '"extends"', '"rules"');
		const codes = { a: { description: "x", default: "warn", legacey: true } };
		onlyProblem({ ...recipes, codes }, "codes.a.legacey", '"description"', '"default"');
		onlyProblem({ ...recipes, types: { Recipe: { require: [] } } }, "types.Recipe.require", '"required"', '"fields"');
		onlyProblem({ ...recipes, profiles: { cookbook: { concept: {} } } }, "profiles.cookbook.concept", '"concepts"');
	});

	it("keeps a pattern and style_graph as they are, and calls neither", () => {
		const plugin = decoded({ ...recipes, ...styles, style_graph: () => assert.fail("called") });
		const check = plugin.style_rules?.asides?.check;
		assert.strictEqual(
			check?.kind === "pattern" ? check.patterns[0]?.find : undefined,
			styles.style_rules.asides.check.patterns[0]?.find,
		);
	});

	it("names each mistake in a style, a rule and a group by its path", () => {
		const { short } = styles.style_rules;
		const rules = (rule: object) => ({ ...recipes, style_rules: { short: { ...short, ...rule } } });
		onlyProblem(rules({ guidence: "x" }), "style_rules.short.guidence", "Unknown key", '"guidance"');
		onlyProblem(rules({ title: " " }), "style_rules.short.title");
		onlyProblem(rules({ level: "error" }), "style_rules.short.level");
		onlyProblem({ ...recipes, style_groups: { tone: { title: "Tone", name: "x" } } }, "style_groups.tone.name");
		onlyProblem({ ...recipes, style_rules: { "Not A Name": short } }, "style_rules.Not A Name");
		onlyProblem({ ...recipes, styles: { none: {} } }, "styles.none");
		assert.deepStrictEqual(problemsOf({ ...recipes, style_rules: { constructor: short } }), []);
		for (const style_graph of [{}, "./graph.js", null]) {
			onlyProblem({ ...recipes, style_graph }, "style_graph", "function");
		}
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

describe("Plugin.decode, several mistakes in one table", () => {
	it("reports each spelling and each phrase, once", () => {
		const rule = {
			title: "sign in",
			guidance: "Write it so.",
			check: {
				kind: "word",
				word: "sign in",
				replaces: { "->": "report", " log in": "report", "log on ": "report", login: "report", " - ": "advise" },
				except: ["--", "log in page", "=="],
			},
		};
		const at = "style_rules.sign-in.check";
		assert.deepStrictEqual(problemsOf({ contract: 1, name: "house", style_rules: { "sign-in": rule } }), [
			`${at}.replaces: the spelling "->" holds no letter or digit`,
			`${at}.replaces: the spelling " log in" starts or ends with white space`,
			`${at}.replaces: the spelling "log on " starts or ends with white space`,
			`${at}.replaces: the spelling " - " holds no letter or digit`,
			`${at}.replaces: the spelling " - " starts or ends with white space`,
			`${at}.except: the phrase "--" holds no letter or digit`,
			`${at}.except: the phrase "==" holds no letter or digit`,
		]);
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

	it("is one major", () => {
		assert.deepStrictEqual(Plugin.CONTRACT, { current: 1, supported: [1, 1] });
	});
});

describe("Plugin.decode, names", () => {
	it("refuses a name that is not one, and each reserved name", () => {
		for (const name of ["Recipes", "r", "has/slash", "@okfit/recipes", "a".repeat(33), 7]) {
			onlyProblem({ contract: 1, name }, "name");
		}
		// Every bare core [lint] key is held, derived from the table so a later one is with no edit here.
		const bare = Object.keys(LintTable.fields).filter((key) => !key.includes("_"));
		// A one-word lint key reserves that name, and a published plugin with it is then refused: a compatibility cost.
		assert.deepStrictEqual(bare, ["stale"]);
		for (const name of ["none", "core", "markdown", "profile", "okfit", ...bare]) {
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

/** What a plugin's code may read (#736): frozen. A new key of `Facts` stays out until the contract says otherwise. */
const EXPOSED = [
	"Actors",
	"Bundle",
	"ConfigFile",
	"DeclaredVersion",
	"Document",
	"Layout",
	"LinkTargets",
	"NonConcepts",
	"Now",
	"ReferencedConcepts",
	"Scaffolds",
	"SupersededByTarget",
	"Tags",
	"TypeRules",
	"Walk",
];

describe("PluginApi", () => {
	it("is nine members", () => assert.lengthOf(Object.keys(MEMBERS), 9));

	it("exposes exactly fifteen facts to a plugin, each the handle core's own checks read", () => {
		assert.deepStrictEqual(
			Object.keys(ProfileFacts).sort(),
			EXPOSED,
			"the facts a plugin reads are frozen: keep a fact core adds for its own checks out of ProfileFacts",
		);
		assert.isTrue(Object.isFrozen(ProfileFacts));
		for (const [name, key] of Object.entries(ProfileFacts)) {
			assert.strictEqual<unknown>(key, Facts[name as keyof typeof Facts], name);
		}
		// Control: core has facts of its own that a plugin is not given.
		assert.includeMembers(Object.keys(Facts), [
			"Markdown",
			"Outline",
			"OutlineShape",
			"OverrideSelectors",
			"Shapes",
			"UnknownLintKeys",
		]);
	});

	it("leaves core's own facts out of its type", () => {
		const api = { Facts: ProfileFacts } as unknown as PluginApi;
		// @ts-expect-error the outline is not part of the plugin contract
		assert.isUndefined(api.Facts.Outline);
		// @ts-expect-error nor are the resolved shapes
		assert.isUndefined(api.Facts.Shapes);
		// @ts-expect-error nor is the text and parse of a file that is no concept
		assert.isUndefined(api.Facts.Markdown);
	});

	it("hands a plugin the Path and Digest services a memoized check may require", () => {
		const api: PluginApi = {
			contract: 1,
			Check,
			Facts: ProfileFacts,
			Diagnostic,
			DiagnosticRange,
			DiagnosticFix,
			Effect,
			Path: Path.Path,
			Digest: Digest.Digest,
		};
		const check = api.Check.make({
			id: "recipes/photos",
			codes: ["recipes/missing-photo"],
			source: "profile",
			scope: "document",
			status: "implemented",
			kind: "memoized",
			reads: { document: api.Facts.Document },
			run: () =>
				api.Effect.gen(function* () {
					yield* api.Path;
					yield* api.Digest;
					return [];
				}),
		});
		assert.strictEqual(check.id, "recipes/photos");
	});
});

describe("Plugin.decode, what init writes is decided at decode", () => {
	const RLO = "a\u202Eb";
	/** The hostile spellings of a path: traversal, absolute, a drive, a backslash, a hidden character, a newline. */
	const HOSTILE_PATHS: ReadonlyArray<readonly [string, string]> = [
		["traversal", "../../etc"],
		["traversal inside", "a/../b"],
		["dot segment", "a/./b"],
		["absolute", "/abs"],
		["drive", "C:\\x"],
		["backslash", "a\\b"],
		["empty segment", "a//b"],
		["right-to-left override", RLO],
		["newline", "a\nb"],
		["empty", ""],
	];
	const preset = (surface: Record<string, unknown>) => ({
		name: "p",
		description: "A preset.",
		additive: false,
		surfaces: [{ file: "surfaces/readme.md", frontmatter: { type: "Surface" }, body: "# readme\n", ...surface }],
	});
	const withProfile = (base: Record<string, unknown>) => ({ contract: 1, name: "tiny", profiles: { base } });
	const withLayout = (directory: string) => withProfile({ layout: { directories: [{ directory, type: "Recipe" }] } });
	const withPreset = (surface: Record<string, unknown>) => withProfile({ docs_presets: [preset(surface)] });

	it("accepts the ordinary spellings (control)", () => {
		assert.deepStrictEqual(problemsOf(withLayout("recipes")), []);
		assert.deepStrictEqual(problemsOf(withLayout("docs/recipes")), []);
		assert.deepStrictEqual(problemsOf(withPreset({})), []);
		assert.deepStrictEqual(problemsOf(withPreset({ body: "# a\n\n\tindented\r\nline\n" })), []);
	});

	for (const [label, directory] of HOSTILE_PATHS) {
		it(`refuses a layout directory that is ${label}`, () => {
			const problems = problemsOf(withLayout(directory));
			assert.isTrue(
				problems.some((line) => line.startsWith("profiles.base.layout.directories.0.directory:")),
				problems.join(" | "),
			);
		});
		it(`refuses a docs preset file that is ${label}`, () => {
			const problems = problemsOf(withPreset({ file: directory }));
			assert.isTrue(
				problems.some((line) => line.startsWith("profiles.base.docs_presets.0.surfaces.0.file:")),
				problems.join(" | "),
			);
		});
	}

	it("refuses a hidden character or a control character in a body, but not layout whitespace", () => {
		for (const body of [`# a ${RLO}`, "# a\u0000", "# a\u200B", "# a\r"]) {
			const problems = problemsOf(withPreset({ body }));
			assert.isTrue(
				problems.some((line) => line.startsWith("profiles.base.docs_presets.0.surfaces.0.body:")),
				JSON.stringify(body),
			);
		}
	});

	it("refuses a hidden or control character in a frontmatter key or value, naming the key", () => {
		for (const frontmatter of [
			{ type: "Surface", title: `a ${RLO}` },
			{ type: "Surface", title: "a\nb" },
			{ [`x-${RLO}`]: "v" },
			{ "x\nkey": "v" },
		]) {
			const problems = problemsOf(withPreset({ frontmatter }));
			assert.isTrue(
				problems.some((line) => line.startsWith("profiles.base.docs_presets.0.surfaces.0.frontmatter")),
				JSON.stringify(frontmatter),
			);
		}
	});

	it("never echoes the hostile text: the message shows it with markers", () => {
		const [line] = problemsOf(withLayout(RLO));
		assert.isFalse(line?.includes("\u202E") ?? true, line);
		assert.isTrue(line?.includes("U+202E") ?? false, line);
	});
});
