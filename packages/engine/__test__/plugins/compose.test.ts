import { assert, describe, it } from "@effect/vitest";
import type { PluginDeclaration, PluginDefinition } from "@okfit/core";
import { Effect, Option } from "effect";
import {
	NOTHING_COMPOSED,
	compose,
	compositionOf,
	declaredCodesFor,
	isIncomplete,
	knownPluginsOf,
	pluginNotesOf,
	qualifiedCodes,
} from "../../src/plugins/compose.js";
import { loadPlugin } from "../../src/plugins/load.js";
import type { PluginOutcome, PluginRefusal } from "../../src/plugins/resolver.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import { loadProfile } from "../../src/profiles/load.js";

type Definition = Partial<Omit<PluginDefinition, "contract" | "name">>;

const described = (...names: ReadonlyArray<string>) =>
	Object.fromEntries(names.map((name) => [name, { description: `${name}.` }]));

/** What the resolver answers for a plugin of this definition. */
const loaded = (name: string, definition: Definition = {}): PluginOutcome => ({
	_tag: "Loaded",
	plugin: Effect.runSync(
		loadPlugin({ origin: "path", name, display: `${name}.ts`, definition: { contract: 1, name, ...definition } }),
	),
	sources: { module: `/repo/${name}.ts`, digest: name },
});

const REFUSAL: PluginRefusal = { code: "plugin-unloadable", message: "it threw" };
const refused: PluginOutcome = { _tag: "Refused", refusal: REFUSAL };

const builtin = (name: string, tables: Record<string, unknown> = {}): LoadedProfile =>
	Effect.runSync(loadProfile({ origin: "builtin", manifest: { profile: { name, contract: 1 }, ...tables } }));

interface Declared extends PluginDeclaration {
	readonly outcome: PluginOutcome;
}

const composed = (
	plugins: Readonly<Record<string, Partial<Declared> & Pick<Declared, "outcome">>>,
	requested = "none",
	profile?: LoadedProfile,
) =>
	compose({
		requested,
		profile: Option.fromUndefinedOr(profile),
		declared: Object.fromEntries(
			Object.entries(plugins).map(([name, { outcome: _, ...declaration }]) => [
				name,
				{ path: `${name}.ts`, ...declaration },
			]),
		),
		outcomes: new Map(Object.entries(plugins).map(([name, { outcome }]) => [name, outcome])),
	});

const messagesOf = ({ problems }: ReturnType<typeof composed>) =>
	problems.map(({ code, message }) => `${code}: ${message}`);

describe("compose, with no plugin", () => {
	it("is the profile alone, the same value each time, or nothing", () => {
		const profile = builtin("home", { types: described("Note") });
		const one = composed({}, "home", profile);
		assert.strictEqual(one.composition, composed({}, "home", profile).composition);
		assert.strictEqual(one.composition.config, profile.config);
		assert.strictEqual(one.composition.checks, profile.checks);
		assert.deepStrictEqual(one.problems, []);
		assert.strictEqual(composed({}).composition, NOTHING_COMPOSED);
		assert.strictEqual(compositionOf({ profile: Option.some(profile) }), one.composition);
	});
});

describe("compose, the profile", () => {
	const recipes = loaded("recipes", {
		types: described("Recipe", "Ingredient"),
		tags: described("vegan", "quick"),
		styles: { plain: { rules: {} } },
		codes: { found: { description: "Found.", default: "warn" } },
		profiles: { all: {}, some: { types: ["Recipe"], tags: [], description: "A few." } },
	});

	it("of a plugin brings the types and tags it lists, or all of them", () => {
		const all = composed({ recipes: { outcome: recipes } }, "recipes/all");
		assert.deepStrictEqual(Object.keys(all.composition.config?.types ?? {}), ["Recipe", "Ingredient"]);
		assert.deepStrictEqual(Object.keys(all.composition.config?.tags ?? {}), ["vegan", "quick"]);
		const some = composed({ recipes: { outcome: recipes } }, "recipes/some");
		assert.deepStrictEqual(Object.keys(some.composition.config?.types ?? {}), ["Recipe"]);
		assert.deepStrictEqual(some.composition.config?.tags ?? {}, {});
		assert.deepStrictEqual(some.problems, []);
	});

	it("of a plugin is one the rest of the engine reads as any profile: named in full, its codes the plugin's", () => {
		const { name, origin, path, manifest, code } = Option.getOrThrow(
			composed({ recipes: { outcome: recipes } }, "recipes/some").profile,
		);
		assert.deepStrictEqual([name, origin, path, code], ["recipes/some", "path", "recipes.ts", "none"]);
		assert.deepStrictEqual(manifest.profile, { name: "recipes", contract: 1, description: "A few." });
		assert.deepStrictEqual(Object.keys(manifest.codes ?? {}), ["found"]);
	});

	it("gains what the plugin's own declaration lists", () => {
		const { composition, problems } = composed(
			{ recipes: { outcome: recipes, types: ["Ingredient", "Recipe"], tags: ["quick"] } },
			"recipes/some",
		);
		assert.deepStrictEqual(Object.keys(composition.config?.types ?? {}).sort(), ["Ingredient", "Recipe"]);
		assert.deepStrictEqual(Object.keys(composition.config?.tags ?? {}), ["quick"]);
		assert.deepStrictEqual(problems, []);
	});

	it("that is not chosen brings nothing but what the declaration lists", () => {
		assert.isUndefined(composed({ recipes: { outcome: recipes } }).composition.config?.types);
		const listed = composed({ recipes: { outcome: recipes, types: ["Recipe"] } }).composition.config;
		assert.deepStrictEqual(Object.keys(listed?.types ?? {}), ["Recipe"]);
		assert.isUndefined(listed?.tags);
	});

	it("that no plugin has is a finding with the names there are", () => {
		const outcome = loaded("bare");
		const plugins = { recipes: { outcome: recipes }, bare: { outcome } };
		assert.deepStrictEqual(messagesOf(composed(plugins, "recipes/none-such")), [
			'config-unknown-key: [bundle] profile = "recipes/none-such": the plugin "recipes" has no such profile (its profiles are "all", "some"), so the bundle validates against the defaults',
		]);
		assert.include(messagesOf(composed(plugins, "bare/x"))[0], "it has no profile");
		assert.include(messagesOf(composed(plugins, "constructor/x"))[0], 'it declares "bare", "recipes"');
		assert.include(messagesOf(composed(plugins, "recipes/constructor"))[0], "has no such profile");
		assert.isTrue(Option.isNone(composed(plugins, "recipes/none-such").profile));
		assert.include(messagesOf(composed({}, "recipes/all"))[0], "it declares none");
	});

	it("by a bare name is okfit's own, and the finding says how to write a plugin's", () => {
		assert.deepStrictEqual(messagesOf(composed({ recipes: { outcome: recipes } }, "all")), [
			'config-unknown-key: [bundle] profile = "all": a bare name is one of okfit\'s own profiles; for the plugin\'s profile write "recipes/all"',
		]);
		assert.deepStrictEqual(messagesOf(composed({ recipes: { outcome: recipes } }, "unheard-of")), []);
		assert.deepStrictEqual(messagesOf(composed({ recipes: { outcome: recipes } }, "all", builtin("all"))), []);
	});
});

describe("compose, two sources of one definition", () => {
	const a = loaded("aa", { types: described("Note", "Own"), profiles: { p: { types: ["Note"] } } });
	const b = loaded("bb", { types: described("Note"), tags: described("quick") });

	it("reports it once and takes the first plugin's by name, whatever the order in the file", () => {
		const one = composed({ aa: { outcome: a, types: ["Note"] }, bb: { outcome: b, types: ["Note"] } });
		const other = composed({ bb: { outcome: b, types: ["Note"] }, aa: { outcome: a, types: ["Note"] } });
		assert.deepStrictEqual(one, other);
		assert.deepStrictEqual(messagesOf(one), [
			'plugin-definition-clash: the type "Note" is defined by the plugin "aa" and the plugin "bb": that of the plugin "aa" is used, the first by name; leave it out of the `types` list of all but one',
		]);
		assert.strictEqual(one.problems[0]?.plugin, "bb");
	});

	it("takes the profile's, a built-in one's or a plugin's, and takes it whole", () => {
		const profile = builtin("home", { types: { Note: { description: "The profile's.", guidance: "Brief." } } });
		const own = composed({ aa: { outcome: a, types: ["Note", "Own"] } }, "home", profile);
		assert.deepStrictEqual(own.composition.config?.types?.Note, { description: "The profile's.", guidance: "Brief." });
		assert.property(own.composition.config?.types, "Own");
		assert.lengthOf(own.problems, 1);
		assert.include(own.problems[0]?.message ?? "", "the profile's definition is used");
		const chosen = composed({ aa: { outcome: a }, bb: { outcome: b, types: ["Note"] } }, "aa/p");
		assert.strictEqual(chosen.problems[0]?.plugin, "bb");
		assert.include(chosen.problems[0]?.message ?? "", 'by the profile "aa/p" and the plugin "bb"');
	});

	it("names every one of three", () => {
		const third = loaded("cc", { types: described("Note") });
		const { problems } = composed({
			cc: { outcome: third, types: ["Note"] },
			aa: { outcome: a, types: ["Note"] },
			bb: { outcome: b, types: ["Note"] },
		});
		assert.lengthOf(problems, 1);
		assert.include(problems[0]?.message ?? "", 'the plugin "aa" and the plugin "bb" and the plugin "cc"');
	});

	it("a listed name the plugin does not define is a finding, once", () => {
		assert.deepStrictEqual(
			messagesOf(composed({ bb: { outcome: b, types: ["Nope", "Nope", "constructor"], tags: ["slow"] } })),
			[
				'config-unknown-key: [plugins.bb] types lists "Nope", a type the plugin does not define (its types are "Note")',
				'config-unknown-key: [plugins.bb] types lists "constructor", a type the plugin does not define (its types are "Note")',
				'config-unknown-key: [plugins.bb] tags lists "slow", a tag the plugin does not define (its tags are "quick")',
			],
		);
	});
});

describe("compose, what every loaded plugin gives", () => {
	const style = (max_words: number) => ({ rules: { "sentence-length": { max_words } } });

	it("its styles under its name, and under their own name when its profile is chosen", () => {
		const plugins = {
			aa: { outcome: loaded("aa", { styles: { plain: style(5) }, profiles: { p: {} } }) },
			bb: { outcome: loaded("bb", { styles: { plain: style(9) } }) },
		};
		assert.deepStrictEqual(composed(plugins).composition.config?.styles, {
			"aa/plain": style(5),
			"bb/plain": style(9),
		});
		assert.deepStrictEqual(composed(plugins, "aa/p").composition.config?.styles?.plain, style(5));
	});

	it("its codes in its own namespace, one named constructor included", () => {
		const code = { description: "One.", default: "info" as const };
		const { composition } = composed(
			{ aa: { outcome: loaded("aa", { codes: { one: code } }) }, bb: { outcome: loaded("bb") } },
			"home",
			builtin("home", { codes: { two: code } }),
		);
		assert.deepStrictEqual(qualifiedCodes(composition), ["home/two", "aa/one"]);
		assert.deepStrictEqual(declaredCodesFor(composition, "aa/one"), { one: code });
		assert.isUndefined(declaredCodesFor(composition, "constructor/one"));
		assert.isUndefined(declaredCodesFor(composition, "stale"));
		assert.deepStrictEqual(knownPluginsOf(composition), [
			{ name: "aa", codes: ["one"], styles: [] },
			{ name: "bb", codes: [], styles: [] },
		]);
	});
});

describe("compose, a plugin that did not load", () => {
	it("is one problem, whatever asks for it, and leaves the rest as they are", () => {
		const { profile, composition, problems } = composed(
			{ bad: { outcome: refused, types: ["Lost"], version: "1.0.0" }, good: { outcome: loaded("good") } },
			"bad/home",
		);
		assert.isTrue(Option.isNone(profile));
		assert.deepStrictEqual(problems, [{ ...REFUSAL, plugin: "bad" }]);
		assert.isTrue(isIncomplete(composition));
		assert.deepStrictEqual(
			composition.plugins.map(({ name, state, version }) => [name, state, version]),
			[
				["bad", "refused", "1.0.0"],
				["good", "loaded", undefined],
			],
		);
		assert.deepStrictEqual(knownPluginsOf(composition)[0], { name: "bad", codes: undefined, styles: undefined });
	});

	it("counts as loaded while its last good version serves, and still says why", () => {
		const outcome = { ...(loaded("aa", { types: described("Note") }) as object), retained: REFUSAL } as PluginOutcome;
		const { composition, problems } = composed({ aa: { outcome, types: ["Note"] } });
		assert.isFalse(isIncomplete(composition));
		assert.strictEqual(composition.plugins[0]?.state, "retained");
		assert.property(composition.config?.types, "Note");
		assert.deepStrictEqual(problems, [{ ...REFUSAL, plugin: "aa" }]);
		assert.deepStrictEqual(pluginNotesOf(composition), [
			{ manifest: "/repo/aa.ts", digest: "aa", refusal: "it threw", role: "plugin" },
		]);
	});

	it("is one whose name the bundle's profile has already: their codes could not be told apart", () => {
		const { composition, problems } = composed({ home: { outcome: loaded("home") } }, "home", builtin("home"));
		assert.strictEqual(composition.plugins[0]?.state, "refused");
		assert.strictEqual(problems[0]?.code, "plugin-unloadable");
		assert.include(problems[0]?.message ?? "", "the bundle's profile has the same name");
	});
});
