import { assert, describe, it } from "@effect/vitest";
import type { PluginApi, PluginDefinition, ProfileDefinition, StyleGraphInput } from "@okfit/core";
import { Plugin, StyleBook } from "@okfit/core";
import { Result } from "effect";
import type { CheckedPlugin } from "../src/index.js";
import * as Sdk from "../src/index.js";
import { definePlugin, defineProfile, defineStyle, defineStyleRule } from "../src/index.js";

/** The design's example, a check included. */
const recipes = definePlugin({
	name: "recipes",
	description: "A collection of recipes.",
	types: { Recipe: { description: "One dish.", required: ["serves"] } },
	tags: { vegan: { description: "No animal products." } },
	codes: { "unused-ingredient": { description: "An ingredient no step uses.", default: "warn" } },
	profiles: {
		cookbook: { description: "A cookbook.", types: ["Recipe"], concepts: { required: ["title", "description"] } },
	},
	checks: (okfit) => [
		okfit.Check.make({
			id: "recipes/ingredients",
			codes: ["recipes/unused-ingredient"],
			source: "profile",
			scope: "document",
			status: "implemented",
			kind: "memoized",
			reads: { document: okfit.Facts.Document },
			run: () => okfit.Effect.succeed([]),
		}),
	],
});

const decodes = (plugin: unknown): boolean => Result.isSuccess(Plugin.decode(plugin));

describe("@okfit/sdk", () => {
	it("exports the four functions and nothing else at run time", () => {
		assert.deepStrictEqual(Object.keys(Sdk).sort(), [
			"definePlugin",
			"defineProfile",
			"defineStyle",
			"defineStyleRule",
		]);
	});
});

describe("definePlugin", () => {
	it("returns what it was given and contract 1", () => {
		const input = { name: "tiny", types: { Note: {} }, checks: () => [] };
		const plugin = definePlugin(input);
		assert.deepStrictEqual(plugin, { ...input, contract: 1 });
		assert.strictEqual(plugin.types, input.types);
		assert.strictEqual(plugin.checks, input.checks);
		assert.isFalse(Object.hasOwn(input, "contract"), "the input is left as it was");
	});

	it("makes a definition okfit decodes", () => {
		assert.isTrue(decodes(recipes));
		// Control: the same definition without the contract is refused.
		const { contract: _, ...bare } = recipes;
		assert.isFalse(decodes(bare));
	});

	it("keeps the names a plugin wrote in its type, and is a PluginDefinition", () => {
		const definition: PluginDefinition = recipes;
		assert.strictEqual(definition.name, "recipes");
		const name: "recipes" = recipes.name;
		const [type]: readonly ["Recipe"] = recipes.profiles.cookbook.types;
		assert.deepStrictEqual([name, type], ["recipes", "Recipe"]);
	});

	it("types what `checks` receives", () => {
		definePlugin({
			name: "typed",
			checks: (okfit) => {
				const api: PluginApi = okfit;
				// @ts-expect-error what okfit passes in is a fixed list
				assert.isUndefined(api.FileSystem);
				return [];
			},
		});
	});
});

describe("definePlugin, what does not compile", () => {
	it("a profile that names a type or a tag the plugin does not define", () => {
		const wrongType = definePlugin({
			name: "recipes",
			types: { Recipe: {} },
			// @ts-expect-error the plugin defines no Menu
			profiles: { cookbook: { types: ["Recipe", "Menu"] } },
		});
		const wrongTag = definePlugin({
			name: "recipes",
			// @ts-expect-error the plugin defines no tag at all
			profiles: { cookbook: { tags: ["vegan"] } },
		});
		// What the compiler refuses, okfit refuses too.
		assert.isFalse(decodes(wrongType));
		assert.isFalse(decodes(wrongTag));
	});

	it("the same mistake in a profile written with defineProfile", () => {
		const profile = defineProfile({ types: ["Menu"] });
		// @ts-expect-error the plugin defines no Menu
		assert.isFalse(decodes(definePlugin({ name: "recipes", types: { Recipe: {} }, profiles: { cookbook: profile } })));
	});

	it("a key a plugin or a profile does not have", () => {
		// @ts-expect-error only a profile holds lint
		assert.isFalse(decodes(definePlugin({ name: "recipes", lint: { status_missing: "warn" } })));
		// @ts-expect-error a misspelt key of a profile
		assert.isFalse(decodes(definePlugin({ name: "recipes", profiles: { cookbook: { concept: {} } } })));
	});

	it("a key that has no place, whose type names it, so the compiler's error does", () => {
		const top: CheckedPlugin<{ name: "a"; lint: object }>["lint"] = { "is no key okfit knows here": "lint" };
		const inProfile: CheckedPlugin<{ name: "a"; profiles: { p: { lnt: object } } }>["profiles"]["p"]["lnt"] = {
			"is no key okfit knows here": "lnt",
		};
		assert.notDeepEqual<unknown>(top, inProfile);
	});

	it("a key a type, a style, a code or a table of a profile does not have", () => {
		// @ts-expect-error a style has a description, a parent and rules
		assert.isFalse(decodes(definePlugin({ name: "recipes", styles: { friendly: { avoid: {} } } })));
		// @ts-expect-error a misspelt key of a type
		assert.isFalse(decodes(definePlugin({ name: "recipes", types: { Recipe: { require: ["serves"] } } })));
		const code = definePlugin({
			name: "recipes",
			// @ts-expect-error a code has a description and a default
			codes: { a: { description: "x", default: "warn", legacey: true } },
		});
		assert.isFalse(decodes(code));
		const nested = definePlugin({
			name: "recipes",
			types: { Recipe: { fields: { serves: { description: "How many." } } } },
			// @ts-expect-error a misspelt key of [concepts]
			profiles: { cookbook: { concepts: { require: ["title"] } } },
		});
		assert.isFalse(decodes(nested));
	});

	it("leaves every table that is right alone, one written apart and widened included", () => {
		const types: NonNullable<PluginDefinition["types"]> = {
			Recipe: { required: ["serves"], fields: { serves: { description: "How many.", values: { two: "Two." } } } },
			Note: { shape: false },
		};
		const plugin = definePlugin({
			name: "recipes",
			types,
			style_groups: { tone: { title: "Tone" } },
			style_rules: { short: { title: "Short", guidance: "Be brief.", group: "tone" } },
			styles: { plain: { description: "Plain.", rules: { short: true, "okfit/simply": { level: "info" } } } },
			profiles: {
				cookbook: {
					bundle: { non_concepts: ["**/README.md"] },
					lint: { status_missing: "warn", markdown: { default: "off" } },
					markdown: { rules: { "line-length": { line_length: 80 } } },
					overrides: { drafts: { files: ["okf/drafts/**"], lint: { status_missing: "off" } } },
					layout: { directories: [{ directory: "recipes", type: "Recipe" }] },
				},
			},
		});
		assert.isTrue(decodes(plugin));
	});

	it("a value of the wrong kind", () => {
		// @ts-expect-error a level is off, info, warn or error
		assert.isFalse(decodes(definePlugin({ name: "a1", codes: { x: { description: "x", default: "loud" } } })));
	});
});

describe("defineProfile", () => {
	it("returns its input itself, which a plugin then lists", () => {
		const input = { types: ["Recipe"], concepts: { required: ["title"] } } as const;
		const cookbook = defineProfile(input);
		assert.strictEqual(cookbook, input);
		const plugin = definePlugin({ name: "recipes", types: { Recipe: {} }, profiles: { cookbook } });
		assert.isTrue(decodes(plugin));
	});

	it("a profile whose names the compiler cannot see is left for okfit to judge", () => {
		const wide: ProfileDefinition = { types: ["Menu"] };
		assert.isFalse(decodes(definePlugin({ name: "recipes", types: { Recipe: {} }, profiles: { wide } })));
	});
});

/** A rule written apart, with a pattern. */
const asides = defineStyleRule({
	title: "Asides",
	guidance: "Leave asides out.",
	check: { kind: "pattern", patterns: [{ find: /\(see below\)/giu, say: "an aside" }] },
});

describe("writing styles", () => {
	it("a rule and a style are returned as they are, and a plugin takes both", () => {
		const input = { title: "Short", guidance: "Be brief." };
		assert.strictEqual(defineStyleRule(input), input);
		const style = { extends: "okfit/plain", rules: { asides: true } } as const;
		assert.strictEqual(defineStyle(style), style);
		const plugin = definePlugin({ name: "house", style_rules: { asides }, styles: { docs: defineStyle(style) } });
		assert.isTrue(decodes(plugin));
	});

	it("a pattern written in place is a pattern, and compiles", () => {
		const plugin = definePlugin({
			name: "house",
			style_rules: {
				asides: {
					title: "Asides",
					guidance: "Leave asides out.",
					check: { kind: "pattern", patterns: [{ find: /\(see below\)/giu, say: "an aside" }] },
				},
			},
		});
		assert.isTrue(decodes(plugin));
	});

	it("a key a rule, its check, a group or a style does not have does not compile", () => {
		// @ts-expect-error a misspelt key of a rule
		const rule = defineStyleRule({ title: "Short", guidance: "Be brief.", guidence: "x" });
		assert.isFalse(decodes(definePlugin({ name: "house", style_rules: { rule } })));
		// @ts-expect-error a style has rules, not a rule
		const style = defineStyle({ rule: {} });
		assert.isFalse(decodes(definePlugin({ name: "house", styles: { style } })));
		const inPlace = definePlugin({
			name: "house",
			// @ts-expect-error a misspelt key of a rule in place
			style_rules: { short: { title: "Short", guidance: "Be brief.", guidence: "x" } },
		});
		assert.isFalse(decodes(inPlace));
		// @ts-expect-error a group has a title and a description
		assert.isFalse(decodes(definePlugin({ name: "house", style_groups: { tone: { title: "Tone", name: "x" } } })));
	});

	it("style_graph gets what it needs to add an edge by hand, typed, and its graph is used", () => {
		const plugin = definePlugin({
			name: "house",
			style_rules: { asides, short: { title: "Short", guidance: "Be brief." } },
			styles: { docs: { rules: { asides: true } } },
			style_graph: ({ Graph, Option }, graph) => {
				const at = (id: string) =>
					Graph.findNode(graph, (node) => node.kind === "rule" && node.id === id).pipe(Option.getOrThrow);
				return Graph.mutate(graph, (mutable) => {
					Graph.addEdge(mutable, at("house/asides"), at("house/short"), { kind: "related" });
					const since = Graph.addNode(mutable, {
						kind: "rule",
						id: "house/since",
						rule: {
							title: "since",
							guidance: 'Write "because" for a reason.',
							check: { kind: "pattern", patterns: [{ find: /, since\b/iu, say: "because" }] },
						},
					});
					Graph.addEdge(mutable, since, at("house/short"), { kind: "contrasts" });
				});
			},
		});
		assert.isTrue(decodes(plugin));
		const book = StyleBook.of([plugin]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(book.rule("house/asides")?.related, ["house/short"]);
		assert.deepStrictEqual(book.rule("house/since")?.contrasts, ["house/short"]);
	});

	it("the graph a style_graph is given is one it may return", () => {
		const plugin = definePlugin({
			name: "house",
			style_rules: { asides },
			style_graph: (_, graph) => {
				const given: StyleGraphInput = graph;
				return given;
			},
		});
		assert.deepStrictEqual(StyleBook.of([plugin]).problems, []);
	});

	it("a field of another kind of check does not compile in place", () => {
		const plugin = definePlugin({
			name: "house",
			style_rules: {
				// @ts-expect-error a limit of words has no spellings
				short: { title: "x", guidance: "x", check: { kind: "sentence-length", max_words: 9, replaces: {} } },
			},
		});
		assert.isFalse(decodes(plugin));
	});
});
