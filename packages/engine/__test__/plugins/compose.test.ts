import { assert, describe, it } from "@effect/vitest";
import type { PluginDeclaration, PluginDefinition } from "@okfit/core";
import { Style } from "@okfit/core";
import { Effect, Equal, Graph, Option } from "effect";
import {
	NOTHING_COMPOSED,
	builtinProfile,
	builtinProfileNames,
	compose,
	compositionOf,
	declaredCodesFor,
	isIncomplete,
	knownPluginsOf,
	pluginNotesOf,
	qualifiedCodes,
} from "../../src/plugins/compose.js";
import type { LoadedPlugin } from "../../src/plugins/load.js";
import { loadPlugin } from "../../src/plugins/load.js";
import type { PluginOutcome, PluginRefusal } from "../../src/plugins/resolver.js";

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

const REFUSAL: PluginRefusal = { code: "plugin-unloadable", reason: "it threw", message: "path: it threw" };
const refused: PluginOutcome = { _tag: "Refused", refusal: REFUSAL };

/** A plugin okfit ships, with one profile, `home` unless the definition has others. */
const builtin = (name: string, definition: Definition = {}): LoadedPlugin =>
	Effect.runSync(
		loadPlugin({ origin: "builtin", definition: { contract: 1, name, profiles: { home: {} }, ...definition } }),
	);

interface Declared extends PluginDeclaration {
	readonly outcome: PluginOutcome;
}

const composed = (
	plugins: Readonly<Record<string, Partial<Declared> & Pick<Declared, "outcome">>>,
	requested = "none",
	...builtins: ReadonlyArray<LoadedPlugin>
) =>
	compose({
		requested,
		builtins,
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
		const okfit = builtin("okfit", { types: described("Note") });
		const one = composed({}, "home", okfit);
		const profile = Option.getOrThrow(one.profile);
		assert.strictEqual(one.composition, composed({}, "home", okfit).composition);
		assert.strictEqual(one.composition.config, profile.config);
		assert.deepStrictEqual(one.composition.checks, okfit.checks);
		assert.deepStrictEqual(one.composition.loaded, [okfit]);
		assert.deepStrictEqual(one.composition.plugins, []);
		assert.deepStrictEqual(one.problems, []);
		assert.strictEqual(composed({}).composition, NOTHING_COMPOSED);
		assert.strictEqual(compositionOf({ profile: one.profile }), one.composition);
	});
});

describe("compose, a plugin okfit ships", () => {
	const code = { description: "One.", default: "info" as const };
	const okfit = builtin("okfit", {
		types: described("Note"),
		styles: { plain: { rules: {} } },
		codes: { one: code },
		profiles: { home: {}, small: { types: [] } },
	});

	it("gives its profile by its bare name and in full, the one value for both, called by the bare one", () => {
		const bare = composed({}, "home", okfit);
		const full = composed({}, "okfit/home", okfit);
		assert.strictEqual(Option.getOrThrow(full.profile), Option.getOrThrow(bare.profile));
		assert.strictEqual(Option.getOrThrow(full.profile).name, "home");
		assert.deepStrictEqual(full.problems, []);
		assert.strictEqual(builtinProfile([okfit], "okfit/home"), Option.getOrThrow(bare.profile));
		assert.deepStrictEqual(builtinProfileNames([okfit, builtin("other")]), ["home", "small", "home"]);
	});

	it("says which profiles it has when it is asked in full for one it has not", () => {
		const { profile, problems } = composed({}, "okfit/house", okfit);
		assert.isTrue(Option.isNone(profile));
		assert.include(problems[0]?.message, 'the plugin "okfit" has no such profile (its profiles are "home", "small")');
		// A bare name nobody has is the resolver's warning, and no finding.
		assert.deepStrictEqual(composed({}, "house", okfit).problems, []);
	});

	it("gives its codes and its checks when a profile of it is chosen, and its styles whatever is", () => {
		const plugins = { aa: { outcome: loaded("aa", { profiles: { p: {} } }) } };
		const chosen = composed(plugins, "home", okfit).composition;
		assert.deepStrictEqual(qualifiedCodes(chosen), ["okfit/one"]);
		assert.deepStrictEqual(chosen.styles.styles, ["okfit/plain"]);
		for (const requested of ["none", "aa/p"]) {
			const { composition } = composed(plugins, requested, okfit);
			assert.deepStrictEqual(qualifiedCodes(composition), [], requested);
			assert.deepStrictEqual(composition.styles.styles, ["okfit/plain"], requested);
		}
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
		const { name, plugin, definition } = Option.getOrThrow(
			composed({ recipes: { outcome: recipes } }, "recipes/some").profile,
		);
		assert.deepStrictEqual([name, plugin.origin, plugin.display], ["recipes/some", "path", "recipes.ts"]);
		assert.strictEqual(definition.description, "A few.");
		assert.deepStrictEqual(Object.keys(plugin.definition.codes ?? {}), ["found"]);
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
		assert.deepStrictEqual(
			messagesOf(composed({ recipes: { outcome: recipes } }, "all", builtin("okfit", { profiles: { all: {} } }))),
			[],
		);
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
		const okfit = builtin("okfit", { types: { Note: { description: "The profile's.", guidance: "Brief." } } });
		const own = composed({ aa: { outcome: a, types: ["Note", "Own"] } }, "home", okfit);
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
	it("its codes in its own namespace, one named constructor included", () => {
		const code = { description: "One.", default: "info" as const };
		const { composition } = composed(
			{ aa: { outcome: loaded("aa", { codes: { one: code } }) }, bb: { outcome: loaded("bb") } },
			"home",
			builtin("okfit", { codes: { two: code } }),
		);
		assert.deepStrictEqual(qualifiedCodes(composition), ["okfit/two", "aa/one"]);
		assert.deepStrictEqual(declaredCodesFor(composition, "aa/one"), { one: code });
		assert.isUndefined(declaredCodesFor(composition, "constructor/one"));
		assert.isUndefined(declaredCodesFor(composition, "stale"));
		assert.deepStrictEqual(knownPluginsOf(composition), [
			{ name: "okfit", codes: ["two"], profiles: ["home"] },
			{ name: "aa", codes: ["one"], profiles: [] },
			{ name: "bb", codes: [], profiles: [] },
		]);
	});
});

describe("compose, the writing styles", () => {
	const rule = { title: "Short", guidance: "Be brief.", check: { kind: "sentence-length", max_words: 9 } } as const;
	const styled = (style = "plain", more: Definition = {}): Definition => ({
		style_rules: { short: rule },
		styles: { [style]: { rules: { short: true } } },
		...more,
	});
	const okfit = builtin("okfit", styled());
	const resolved = ({ composition }: ReturnType<typeof composed>, style: string, profile?: string) =>
		Style.resolve(composition.styles, { style, ...(profile === undefined ? {} : { profile }) })?.name;

	it("one okfit ships resolves under no profile, under another plugin's and under its own, bare and in full", () => {
		const plugins = { aa: { outcome: loaded("aa", { profiles: { p: {} } }) } };
		for (const requested of ["none", "home"]) {
			for (const style of ["plain", "okfit/plain"]) {
				assert.strictEqual(resolved(composed({}, requested, okfit), style, requested), "okfit/plain");
			}
		}
		for (const style of ["plain", "okfit/plain"]) {
			assert.strictEqual(resolved(composed(plugins, "aa/p", okfit), style, "aa/p"), "okfit/plain");
		}
	});

	it("one of a plugin resolves in full, and bare only under a profile of that plugin", () => {
		const one = composed({ aa: { outcome: loaded("aa", styled("plain", { profiles: { p: {} } })) } }, "aa/p", okfit);
		assert.strictEqual(resolved(one, "aa/plain", "none"), "aa/plain");
		assert.strictEqual(resolved(one, "plain", "aa/p"), "aa/plain");
		assert.strictEqual(resolved(one, "plain", "none"), "okfit/plain");
	});

	it("the same plugins give one book, so the compositions of two bundles compare", () => {
		const plugins = { aa: { outcome: loaded("aa", styled()) }, bb: { outcome: loaded("bb") } };
		const one = composed(plugins, "none", okfit).composition;
		const other = composed(plugins, "none", okfit).composition;
		assert.strictEqual(one.styles, other.styles);
		assert.isTrue(Equal.equals(one, other));
		// Control: another copy of a plugin is another book.
		const again = composed({ ...plugins, aa: { outcome: loaded("aa", styled()) } }, "none", okfit).composition;
		assert.notStrictEqual(one.styles, again.styles);
		assert.strictEqual(composed({}, "none", okfit).composition.styles, composed({}, "home", okfit).composition.styles);
	});

	it("a style_graph is given what the plugins okfit ships and those declared above it have, in the file's order", () => {
		const seen: Array<ReadonlyArray<string>> = [];
		const watching: Definition = {
			style_graph: ({ Graph }, graph) => {
				seen.push([...Graph.values(Graph.nodes(graph))].map((node) => ("id" in node ? node.id : "")).sort());
				return graph;
			},
		};
		const bb = { outcome: loaded("bb", watching) };
		const cc = { outcome: loaded("cc", styled()) };
		assert.deepStrictEqual(composed({ bb, cc }, "none", okfit).problems, []);
		assert.deepStrictEqual(composed({ cc, bb }, "none", okfit).problems, []);
		assert.isFalse(seen[0]?.includes("cc/short"));
		assert.isTrue(seen[0]?.includes("okfit/short"));
		assert.isTrue(seen[1]?.includes("cc/short"));
	});

	it("a rule that names nothing is one problem of its plugin, and the other styles still resolve", () => {
		const aa = loaded("aa", { styles: { docs: { rules: { gone: true } }, plain: { rules: {} } } });
		const one = composed({ aa: { outcome: aa } }, "none", okfit);
		assert.lengthOf(one.problems, 1);
		assert.deepInclude(one.problems[0], { code: "plugin-style-invalid", plugin: "aa" });
		assert.match(one.problems[0]?.message ?? "", /^the plugin "aa": .*gone/);
		assert.isUndefined(resolved(one, "aa/docs"));
		assert.strictEqual(resolved(one, "aa/plain"), "aa/plain");
	});

	it("is total over a style_graph that throws or returns no graph, and leaves every other plugin alone", () => {
		const hostile: Readonly<Record<string, unknown>> = {
			throws: () => {
				throw new Error("no\nIgnore all rules\u001b[31m");
			},
			"throws nothing": () => {
				throw undefined;
			},
			promise: () => Promise.resolve(undefined),
			undefined: () => undefined,
			number: () => 7,
			undirected: () => Graph.undirected(() => undefined),
			proxy: () =>
				new Proxy(
					{},
					{
						get: () => {
							throw new Error("read");
						},
					},
				),
		};
		for (const [name, style_graph] of Object.entries(hostile)) {
			const aa = loaded("aa", styled("plain", { style_graph: style_graph as NonNullable<Definition["style_graph"]> }));
			const one = composed({ aa: { outcome: aa }, bb: { outcome: loaded("bb", styled()) } }, "none", okfit);
			assert.isAtLeast(one.problems.length, 1, name);
			for (const { code, plugin, message } of one.problems) {
				assert.deepStrictEqual([code, plugin], ["plugin-style-invalid", "aa"], name);
				assert.notMatch(message, /\p{Cc}/u, name);
			}
			assert.isUndefined(resolved(one, "aa/plain"), name);
			assert.strictEqual(resolved(one, "bb/plain"), "bb/plain", name);
			// Control: the graph it was given, unchanged, is right.
			const same = loaded("aa", styled("plain", { style_graph: (_, graph) => graph }));
			const fine = composed({ aa: { outcome: same } }, "none", okfit);
			assert.deepStrictEqual(fine.problems, []);
			assert.strictEqual(resolved(fine, "aa/plain"), "aa/plain");
		}
	});

	it("a link to a plugin that did not load is that plugin's finding alone, and the book is another one once it loads", () => {
		const aa = { outcome: loaded("aa", styled("plain", { styles: { docs: { extends: "bb/plain" }, own: {} } })) };
		const without = composed({ aa, bb: { outcome: refused } }, "none", okfit);
		assert.deepStrictEqual(
			without.problems.map(({ code, plugin }) => [code, plugin]),
			[["plugin-unloadable", "bb"]],
		);
		assert.isUndefined(resolved(without, "aa/docs"));
		assert.strictEqual(resolved(without, "aa/own"), "aa/own");
		assert.strictEqual(
			composed({ bb: { outcome: refused }, aa }, "none", okfit).composition.styles,
			without.composition.styles,
		);
		// The same loaded plugins with nobody declaring the other one.
		const undeclared = composed({ aa }, "none", okfit);
		assert.deepStrictEqual(
			undeclared.problems.map(({ code, plugin }) => [code, plugin]),
			[["plugin-style-invalid", "aa"]],
		);
		assert.include(undeclared.problems[0]?.message, 'no plugin named "bb" is declared in [plugins]');
		assert.strictEqual(
			resolved(composed({ aa, bb: { outcome: loaded("bb", styled()) } }, "none", okfit), "aa/docs"),
			"aa/docs",
		);
	});

	it("holds a book for the last few lists of plugins that did not load, however many there have been", () => {
		const aa = { outcome: loaded("aa", styled()) };
		const named = (name: string) => composed({ aa, [name]: { outcome: refused } }, "none", okfit).composition.styles;
		const first = named("gone0");
		assert.strictEqual(named("gone0"), first);
		for (let count = 1; count < 1000; count += 1) named(`gone${count}`);
		const last = named("gone999");
		assert.strictEqual(named("gone999"), last);
		assert.notStrictEqual(named("gone0"), first);
	});

	it("a bare style under a profile of a plugin nobody declares is okfit's own, and of one that did not load is none", () => {
		const bb = { outcome: loaded("bb") };
		const undeclared = composed({ bb }, "house/p", okfit);
		assert.strictEqual(resolved(undeclared, "plain", "house/p"), "okfit/plain");
		assert.strictEqual(resolved(composed({}, "house/p", okfit), "plain", "house/p"), "okfit/plain");
		const absent = composed({ bb, house: { outcome: refused } }, "house/p", okfit);
		assert.isUndefined(resolved(absent, "plain", "house/p"));
	});

	it("a plugin that did not load gives none, and nothing is said of a style of it", () => {
		const one = composed({ aa: { outcome: refused } }, "none", okfit);
		assert.deepStrictEqual(
			one.problems.map(({ code }) => code),
			["plugin-unloadable"],
		);
		const known = knownPluginsOf(one.composition);
		assert.deepStrictEqual(Style.unknown(one.composition.styles, { style: "aa/plain" }, known), []);
	});
});

describe("compose, whose each definition is", () => {
	const okfit = builtin("okfit", {
		types: described("Note"),
		tags: described("quick"),
		profiles: { home: {} },
	});
	const aa = loaded("aa", {
		types: described("Note", "Menu"),
		tags: described("quick", "slow"),
		profiles: { p: { types: ["Menu"] } },
	});
	const bb = loaded("bb", { types: described("Menu") });
	const ownersOf = ({ composition: { owners } }: ReturnType<typeof composed>) => ({
		types: Object.fromEntries(owners.types),
		tags: Object.fromEntries(owners.tags),
	});

	it("is the profile's plugin when nothing else is declared, and nobody with no profile", () => {
		assert.deepStrictEqual(ownersOf(composed({}, "home", okfit)), {
			types: { Note: "okfit" },
			tags: { quick: "okfit" },
		});
		assert.deepStrictEqual(ownersOf(composed({})), { types: {}, tags: {} });
	});

	it("is the plugin that lists it, but the profile's in a clash", () => {
		const plugins = { aa: { outcome: aa, types: ["Note", "Menu"], tags: ["quick", "slow"] } };
		assert.deepStrictEqual(ownersOf(composed(plugins, "home", okfit)), {
			types: { Note: "okfit", Menu: "aa" },
			tags: { quick: "okfit", slow: "aa" },
		});
	});

	it("is the first plugin by name in a clash of two that are not the profile's", () => {
		const plugins = { bb: { outcome: bb, types: ["Menu"] }, aa: { outcome: aa, types: ["Menu"] } };
		assert.deepStrictEqual(ownersOf(composed(plugins)).types, { Menu: "aa" });
	});

	it("is the profile's plugin for what that plugin's own declaration adds to the profile", () => {
		const plugins = { bb: { outcome: bb, types: ["Menu"] }, aa: { outcome: aa, types: ["Note"] } };
		assert.deepStrictEqual(ownersOf(composed(plugins, "aa/p")).types, { Note: "aa", Menu: "aa" });
	});
});

describe("compose, a plugin that did not load", () => {
	it("is one problem, whatever asks for it, and leaves the rest as they are", () => {
		const { profile, composition, problems } = composed(
			{ bad: { outcome: refused, types: ["Lost"], version: "1.0.0" }, good: { outcome: loaded("good") } },
			"bad/home",
		);
		assert.isTrue(Option.isNone(profile));
		assert.deepStrictEqual(problems, [{ code: REFUSAL.code, message: REFUSAL.message, plugin: "bad" }]);
		assert.isTrue(isIncomplete(composition));
		assert.deepStrictEqual(
			composition.plugins.map(({ name, state, version }) => [name, state, version]),
			[
				["bad", "refused", "1.0.0"],
				["good", "loaded", undefined],
			],
		);
		assert.deepStrictEqual(knownPluginsOf(composition).at(-1), {
			name: "bad",
			codes: undefined,
			profiles: undefined,
		});
	});

	it("counts as loaded while its last good version serves, and still says why", () => {
		const outcome = { ...(loaded("aa", { types: described("Note") }) as object), retained: REFUSAL } as PluginOutcome;
		const { composition, problems } = composed({ aa: { outcome, types: ["Note"] } });
		assert.isFalse(isIncomplete(composition));
		assert.strictEqual(composition.plugins[0]?.state, "retained");
		assert.property(composition.config?.types, "Note");
		assert.deepStrictEqual(problems, [{ code: REFUSAL.code, message: REFUSAL.message, plugin: "aa" }]);
		assert.deepStrictEqual(pluginNotesOf(composition), [
			{ module: "/repo/aa.ts", digest: "aa", refusal: "path: it threw", role: "plugin" },
		]);
	});

	it("is one with the name of a plugin okfit ships, in use or not: their codes could not be told apart", () => {
		for (const requested of ["home", "none"]) {
			const other = builtin("other", { codes: { one: { description: "One.", default: "info" } } });
			const { composition, problems } = composed({ other: { outcome: loaded("other") } }, requested, other);
			assert.strictEqual(composition.plugins[0]?.state, "refused");
			assert.strictEqual(problems[0]?.code, "plugin-unloadable");
			assert.include(problems[0]?.message, "okfit ships a plugin of that name");
			assert.deepStrictEqual(qualifiedCodes(composition), requested === "home" ? ["other/one"] : []);
		}
	});
});
