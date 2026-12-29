import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck, PluginApi } from "@okfit/core";
import { Duration, Effect } from "effect";
import type { PluginSource } from "../../src/plugins/load.js";
import { loadPlugin } from "../../src/plugins/load.js";

const RLO = String.fromCodePoint(0x202e);

type Definition = Readonly<Record<string, unknown>>;
type Spec = Readonly<Record<string, unknown>>;

const CODES = { "unused-ingredient": { description: "An ingredient no step uses.", default: "warn" } };

/** The fields of a check the plugin `recipes` may have, with `over` in place of some. */
const spec = (okfit: PluginApi, over: Spec = {}): Spec => ({
	id: "recipes/ingredients",
	codes: ["recipes/unused-ingredient"],
	source: "profile",
	scope: "document",
	status: "implemented",
	kind: "memoized",
	reads: { document: okfit.Facts.Document },
	run: () => okfit.Effect.succeed([]),
	...over,
});

const recipes = (over: Definition = {}): Definition => ({ contract: 1, name: "recipes", codes: CODES, ...over });

const sourceOf = (definition: unknown, over: Partial<PluginSource> = {}): PluginSource => ({
	origin: "path",
	name: "recipes",
	display: "tools/recipes.ts",
	definition,
	...over,
});

const load = (definition: unknown, over: Partial<PluginSource> = {}) => loadPlugin(sourceOf(definition, over));

const problemsOf = (definition: unknown, over: Partial<PluginSource> = {}) =>
	Effect.map(Effect.flip(load(definition, over)), (rejected) => {
		assert.strictEqual(rejected._tag, "PluginRejected");
		assert.strictEqual(rejected.code, "plugin-unloadable");
		return rejected.problems.join("; ");
	});

/** What refuses the plugin whose one check is {@link spec} with `over` in it. */
const checkProblem = (over: Spec) => problemsOf(recipes({ checks: (okfit: PluginApi) => [spec(okfit, over)] }));

describe("loadPlugin", () => {
	it.effect("gives the definition, the checks and where the plugin came from, frozen", () =>
		Effect.gen(function* () {
			const plugin = yield* load(
				recipes({
					types: { Recipe: { description: "One dish." } },
					checks: (okfit: PluginApi) => [okfit.Check.make(spec(okfit) as never)],
				}),
				{ origin: "package", display: "@okfit/recipes", version: "1.2.0" },
			);
			assert.strictEqual(plugin.name, "recipes");
			assert.strictEqual(plugin.origin, "package");
			assert.strictEqual(plugin.display, "@okfit/recipes");
			assert.strictEqual(plugin.version, "1.2.0");
			assert.strictEqual(plugin.definition.types?.Recipe?.description, "One dish.");
			assert.deepStrictEqual(
				plugin.checks.map((check) => check.id),
				["recipes/ingredients"],
			);
			const [check] = plugin.checks;
			for (const value of [plugin, plugin.definition, plugin.definition.types, plugin.checks, check, check?.codes]) {
				assert.isTrue(Object.isFrozen(value));
			}
		}),
	);

	it.effect("loads a plugin with no checks, which has none", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual((yield* load(recipes())).checks, []);
		}),
	);

	it.effect("calls checks once, with the frozen values of this okfit", () =>
		Effect.gen(function* () {
			const given: Array<PluginApi> = [];
			yield* load(
				recipes({
					checks: (okfit: PluginApi) => {
						given.push(okfit);
						return [];
					},
				}),
			);
			assert.strictEqual(given.length, 1);
			assert.isTrue(Object.isFrozen(given[0]));
			assert.strictEqual(given[0]?.Effect, Effect);
			assert.deepStrictEqual(Object.keys(given[0] ?? {}).toSorted(), [
				"Check",
				"Diagnostic",
				"DiagnosticFix",
				"DiagnosticRange",
				"Digest",
				"Effect",
				"Facts",
				"Path",
				"contract",
			]);
		}),
	);

	it.effect("refuses a value that is no definition, with every problem and its key", () =>
		Effect.gen(function* () {
			for (const value of [undefined, null, 5, "recipes", [], () => ({})]) {
				assert.notStrictEqual(yield* problemsOf(value), "");
			}
			const problems = yield* problemsOf(recipes({ lint: {}, typo: 1 }));
			assert.include(problems, "lint");
			assert.include(problems, "typo");
		}),
	);

	it.effect("names a contract this okfit does not load, whatever else the definition holds", () =>
		Effect.gen(function* () {
			const rejected = yield* Effect.flip(load({ contract: 2, name: 5, shape: "new" }));
			assert.strictEqual(rejected.code, "plugin-contract-unsupported");
			assert.include(rejected.message, "contract 2");
			assert.include(rejected.message, "recipes");
		}),
	);

	it.effect("refuses a plugin declared under another name, giving both, and never calls its checks", () =>
		Effect.gen(function* () {
			let calls = 0;
			const checks = () => {
				calls += 1;
				return [];
			};
			const problems = yield* problemsOf(recipes({ checks }), { name: "cooking" });
			assert.include(problems, '"recipes"');
			assert.include(problems, "[plugins.cooking]");
			assert.strictEqual(calls, 0);
			yield* load(recipes({ checks }));
			assert.strictEqual(calls, 1);
		}),
	);

	it.effect("takes a plugin and codes by names every object has only when they are written", () =>
		Effect.gen(function* () {
			const plugin = yield* load({ contract: 1, name: "constructor" }, { name: "constructor" });
			assert.strictEqual(plugin.name, "constructor");
			// no code of that name is declared, although every object has a property of it
			assert.include(
				yield* problemsOf(
					{
						contract: 1,
						name: "constructor",
						codes: {},
						checks: (okfit: PluginApi) => [spec(okfit, { id: "constructor/x", codes: ["constructor/constructor"] })],
					},
					{ name: "constructor" },
				),
				"constructor/constructor",
			);
		}),
	);

	it.effect("only a built-in may be named okfit, and a built-in needs no declared name", () =>
		Effect.gen(function* () {
			const definition = { contract: 1, name: "okfit" };
			assert.include(yield* problemsOf(definition, { name: "okfit" }), "reserved");
			const plugin = yield* loadPlugin({ origin: "builtin", definition });
			assert.strictEqual(plugin.name, "okfit");
			assert.strictEqual(plugin.origin, "builtin");
			assert.notProperty(plugin, "display");
			assert.notProperty(plugin, "version");
		}),
	);
});

describe("what a plugin's checks may be", () => {
	it.effect("a check may emit a code core lets a plugin's check emit, and require git or disk", () =>
		Effect.gen(function* () {
			const plugin = yield* load(
				recipes({
					checks: (okfit: PluginApi) => [
						spec(okfit, { codes: ["recipes/unused-ingredient", "required-key-missing"], requires: ["git", "disk"] }),
						spec(okfit, { id: "recipes/second", scope: "bundle", kind: "opaque", reads: {} }),
					],
				}),
			);
			assert.strictEqual(plugin.checks.length, 2);
		}),
	);

	const refusals: ReadonlyArray<readonly [string, Spec, string]> = [
		["an id outside the plugin's namespace", { id: "other/ingredients" }, '"other/ingredients"'],
		["an id with no namespace", { id: "ingredients" }, '"ingredients"'],
		["an id whose name is no name", { id: "recipes/In Gredients" }, "In Gredients"],
		["a code the plugin does not declare", { codes: ["recipes/unknown"] }, '"recipes/unknown"'],
		["another plugin's code", { codes: ["other/code"] }, '"other/code"'],
		["a conformance code", { codes: ["yaml-invalid"] }, '"yaml-invalid"'],
		["a markdown rule's code", { codes: ["markdown/no-hard-tabs"] }, '"markdown/no-hard-tabs"'],
		["no code at all", { codes: [] }, "at least one code"],
		["a status that is not implemented", { status: "planned" }, 'status "planned"'],
		["an unavailable status", { status: { unavailable: "x" } }, 'status "unavailable"'],
		["core as its source", { source: "core" }, 'source "core"'],
		["an unknown scope", { scope: "galaxy" }, 'scope "galaxy"'],
		["the scope the engine runs no check at", { scope: "set", kind: "opaque", reads: {} }, 'scope "set"'],
		[
			"a refresh policy that reads no fact of a plugin's",
			{ kind: "opaque", refresh: { reads: { x: { _tag: "FactKey", name: "Style", scope: "bundle" } } } },
			"refresh policy",
		],
		["an unknown kind", { kind: "lazy" }, 'kind "lazy"'],
		["no run", { run: undefined }, "run"],
		["no reads", { reads: undefined }, "reads"],
		[
			"a read that is no fact of a plugin's",
			{ reads: { x: { _tag: "FactKey", name: "Style", scope: "bundle" } } },
			"x",
		],
		["a requirement no plugin may have", { requires: ["secrets"] }, '"secrets"'],
		["a refresh policy on a memoized check", { refresh: { maxAge: 1 } }, "cannot declare refresh"],
		[
			"a refresh policy that is a word",
			{ kind: "opaque", refresh: "often" },
			'"recipes/ingredients" has a refresh policy',
		],
		["an empty refresh policy", { kind: "opaque", refresh: {} }, "neither a `maxAge` nor"],
		["a refresh policy that reads null", { kind: "opaque", refresh: { reads: null, check: () => true } }, "`reads`"],
		["a refresh policy that only reads", { kind: "opaque", refresh: { reads: {} } }, "no function `check`"],
		["a refresh policy that only asks", { kind: "opaque", refresh: { check: () => true } }, "`reads`"],
		["a maxAge that is no Duration", { kind: "opaque", refresh: { maxAge: "soon" } }, "no Duration"],
		["requires that is no list", { requires: "git" }, "`requires` that is no list"],
		["an unknown onEdit", { onEdit: "always" }, "`onEdit`"],
		["an unknown value of documents", { documents: "some" }, "`documents`"],
		["documents outside the bundle", { documents: "all" }, 'documents "all"'],
	];
	for (const [label, over, expected] of refusals) {
		it.effect(`refuses a check with ${label}`, () =>
			Effect.gen(function* () {
				assert.include(yield* checkProblem(over), expected);
			}),
		);
	}

	it.effect("refuses the same id twice", () =>
		Effect.gen(function* () {
			assert.include(
				yield* problemsOf(recipes({ checks: (okfit: PluginApi) => [spec(okfit), spec(okfit)] })),
				'check "recipes/ingredients" is given twice',
			);
		}),
	);
});

describe("a hostile plugin", () => {
	const throwing = (message: string) => () => {
		throw new Error(message);
	};
	const cases: ReadonlyArray<readonly [string, unknown, string]> = [
		["checks that throws", recipes({ checks: throwing("boom") }), "checks threw: boom"],
		[
			"checks that throws what has no text",
			recipes({
				checks: () => {
					throw Object.create(null);
				},
			}),
			"no text form",
		],
		["checks that returns nothing", recipes({ checks: () => undefined }), "did not return a list"],
		["checks that returns a promise that rejects", recipes({ checks: async () => throwing("late")() }), "promise"],
		[
			"a check that is a promise",
			recipes({ checks: () => [Promise.reject(new Error("late"))] }),
			"check that is a promise",
		],
		["a check that is null", recipes({ checks: () => [null] }), "no string id"],
		[
			"a check whose codes are no list",
			recipes({ checks: () => [{ id: "recipes/x", codes: "x" }] }),
			"no list of codes",
		],
		[
			"a check whose getter throws",
			recipes({
				checks: () => [
					{
						get id() {
							return throwing("getter boom")();
						},
					},
				],
			}),
			"getter boom",
		],
		[
			"a list that is a throwing Proxy",
			recipes({ checks: () => new Proxy([], { get: throwing("list boom") }) }),
			"list boom",
		],
		["a definition whose every read throws", new Proxy({}, { get: throwing("proxy boom") }), "proxy boom"],
		[
			"checks that changes what it is given",
			recipes({ checks: (okfit: { contract: number }) => (okfit.contract = 9) }),
			"threw",
		],
	];
	for (const [label, definition, expected] of cases) {
		it.effect(`is one refusal: ${label}`, () =>
			Effect.gen(function* () {
				assert.include(yield* problemsOf(definition), expected);
			}),
		);
	}

	it.effect("is one refusal: a promise in the place of a definition", () =>
		Effect.gen(function* () {
			assert.include(yield* problemsOf(Promise.reject(new Error("late"))), "the default export is a promise");
		}),
	);

	it.effect("gives plain lines, whatever it writes", () =>
		Effect.gen(function* () {
			const problems = yield* problemsOf(recipes({ checks: throwing(`a${RLO}b\nc`) }));
			assert.notInclude(problems, RLO);
			assert.notInclude(problems, "\n");
		}),
	);

	it.effect("is read once: the checks are okfit's own copies", () =>
		Effect.gen(function* () {
			let made: Record<string, unknown> = {};
			let reads = 0;
			const plugin = yield* load(
				recipes({
					checks: (okfit: PluginApi) => {
						made = { ...spec(okfit) };
						return [
							new Proxy(made, {
								get: (target, key) => {
									if (key === "id") reads += 1;
									return Reflect.get(target, key);
								},
							}),
						];
					},
				}),
			);
			assert.strictEqual(reads, 1);
			made.id = "recipes/changed";
			(made.codes as Array<string>).push("recipes/changed");
			const check: AnyCheck | undefined = plugin.checks[0];
			assert.strictEqual(check?.id, "recipes/ingredients");
			assert.deepStrictEqual(check?.codes, ["recipes/unused-ingredient"]);
		}),
	);

	it.effect("gives the runner judged copies: what the module changes or throws later changes nothing", () =>
		Effect.gen(function* () {
			const refresh: Record<string, unknown> = { reads: {}, check: () => true };
			const requires = ["git"];
			let reads = 0;
			const plugin = yield* load(
				recipes({
					checks: (okfit: PluginApi) => [
						spec(okfit, { kind: "opaque", refresh }),
						spec(okfit, { id: "recipes/second", requires }),
						spec(okfit, {
							id: "recipes/late",
							kind: "opaque",
							refresh: {
								get reads() {
									reads += 1;
									if (reads > 1) throw new Error("read twice");
									return {};
								},
								check: () => true,
							},
						}),
						spec(okfit, { id: "recipes/aged", kind: "opaque", refresh: { maxAge: Duration.minutes(5) } }),
					],
				}),
			);
			(refresh.reads as Record<string, unknown>).late = null;
			refresh.reads = null;
			requires.push("secrets");
			const readsOf = (check: AnyCheck | undefined) =>
				check?.refresh !== undefined && "reads" in check.refresh ? check.refresh.reads : undefined;
			const [first, second, late, aged] = plugin.checks;
			assert.deepStrictEqual(Object.keys(first?.refresh ?? {}), ["reads", "check"]);
			assert.deepStrictEqual(readsOf(first), {});
			assert.deepStrictEqual(second?.requires, ["git"]);
			assert.deepStrictEqual(readsOf(late), {});
			assert.deepStrictEqual(aged?.refresh, { maxAge: Duration.minutes(5) });
			for (const { refresh } of [first, late, aged] as ReadonlyArray<AnyCheck>) {
				assert.isTrue(Object.isFrozen(refresh));
				if (refresh !== undefined && "reads" in refresh) assert.isTrue(Object.isFrozen(refresh.reads));
			}
		}),
	);

	it.effect("cannot answer one thing when its codes are judged and another when they are used", () =>
		Effect.gen(function* () {
			let reads = 0;
			const plugin = yield* load(
				recipes({
					checks: (okfit: PluginApi) => [
						spec(okfit, {
							codes: new Proxy(["recipes/unused-ingredient"], {
								get: (target, key) => {
									if (key === "0") reads += 1;
									return key === "0" && reads > 1 ? 5 : Reflect.get(target, key);
								},
							}),
						}),
					],
				}),
			);
			assert.deepStrictEqual(plugin.checks[0]?.codes, ["recipes/unused-ingredient"]);
		}),
	);
});
