import { assert, describe, it } from "@effect/vitest";
import type { PluginApi, PluginDefinition, ProfileDefinition } from "@okfit/core";
import { Plugin } from "@okfit/core";
import { Result } from "effect";
import * as Sdk from "../src/index.js";
import { definePlugin, defineProfile } from "../src/index.js";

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
	it("exports the two functions and nothing else at run time", () => {
		assert.deepStrictEqual(Object.keys(Sdk).sort(), ["definePlugin", "defineProfile"]);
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
