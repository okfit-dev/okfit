import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { CHECKOUT_KEYS, unknownPathsOf } from "../src/internal/unknownPaths.js";
import { OkfitConfig as OkfitConfigCodec, okfitConfigDocumentFields } from "../src/OkfitConfig.js";

// `[checkouts.<name>] trusted` lets a checkout's own plugins run; it is a boolean of the consumer's own config.

const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);

describe("[checkouts.<name>] trusted", () => {
	it.effect("decodes as a boolean and is absent unless written", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({
				checkouts: {
					kit: { repo: "acme/kit", path: ".repos/kit", trusted: true },
					other: { repo: "acme/other", path: ".repos/other" },
				},
			});
			assert.strictEqual(config.checkouts?.kit?.trusted, true);
			assert.isFalse(Object.hasOwn(config.checkouts?.other ?? {}, "trusted"));
			const error = yield* Effect.flip(
				decodeConfig({ checkouts: { kit: { repo: "acme/kit", path: "kit", trusted: "yes" } } }),
			);
			assert.isString(String(error));
		}),
	);
});

describe("[checkouts.<name>] sparse", () => {
	const sparse = (value: unknown) =>
		decodeConfig({ checkouts: { kit: { repo: "acme/kit", path: "kit", sparse: value } } });

	it.effect("takes files and directories, at any depth", () =>
		Effect.gen(function* () {
			const config = yield* sparse(["bundles", "docs/a b", "CLAUDE.md", ".github/x.yml"]);
			assert.deepStrictEqual(config.checkouts?.kit?.sparse, ["bundles", "docs/a b", "CLAUDE.md", ".github/x.yml"]);
		}),
	);

	it.effect("refuses an empty list and an entry that is a pattern or leaves the repository", () =>
		Effect.gen(function* () {
			yield* Effect.flip(sparse([]));
			for (const entry of [
				"",
				" a",
				"a ",
				"/a",
				"../a",
				"a/./b",
				"*.md",
				"a?",
				"a[b]",
				"{a,b}",
				"!a",
				"-a",
				"a\\b",
				"a\nb",
			]) {
				const error = yield* Effect.flip(sparse(["ok", entry]));
				assert.include(String(error), "Expected", JSON.stringify(entry));
			}
		}),
	);
});

describe("private on [bundles.<name>] and [checkouts.<name>]", () => {
	it.effect("decodes as a boolean in both tables and is absent unless written", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({
				bundles: { team: { path: "team", private: true }, open: { path: "open" } },
				checkouts: {
					kit: { repo: "acme/kit", path: ".repos/kit", private: true },
					other: { repo: "acme/other", path: ".repos/other" },
				},
			});
			assert.strictEqual(config.bundles?.team?.private, true);
			assert.isFalse(Object.hasOwn(config.bundles?.open ?? {}, "private"));
			assert.strictEqual(config.checkouts?.kit?.private, true);
			assert.isFalse(Object.hasOwn(config.checkouts?.other ?? {}, "private"));
			assert.isUndefined(config.unknownPaths);
			const error = yield* Effect.flip(decodeConfig({ bundles: { team: { path: "team", private: "yes" } } }));
			assert.isString(String(error));
		}),
	);
});

describe("a stray key under [checkouts.<name>]", () => {
	it("is named, so a misspelt trust key is not silent", () => {
		assert.deepStrictEqual(
			Object.keys(
				unknownPathsOf({ checkouts: { kit: { repo: "acme/kit", path: "kit", trustd: true, trusted: true } } }),
			),
			["checkouts.kit.trustd"],
		);
		// control: every key the schema reads names nothing
		assert.deepStrictEqual(
			unknownPathsOf({ checkouts: { kit: Object.fromEntries(CHECKOUT_KEYS.map((key) => [key, true])) } }),
			{},
		);
		assert.deepStrictEqual(unknownPathsOf({ checkouts: { kit: "not a table" } }), {});
	});

	it("the list of keys it accepts is the keys the published schema declares", () => {
		const checkouts = (
			Schema.toJsonSchemaDocument(okfitConfigDocumentFields, { onExcessProperty: "error" }).schema as {
				properties: { checkouts: { additionalProperties: { properties: Record<string, unknown> } } };
			}
		).properties.checkouts;
		assert.deepStrictEqual([...CHECKOUT_KEYS].sort(), Object.keys(checkouts.additionalProperties.properties).sort());
	});

	it.effect("the decode drops it and records it under unknownPaths", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ checkouts: { kit: { repo: "acme/kit", path: "kit", trustd: true } } });
			assert.deepStrictEqual(Object.keys(config.unknownPaths ?? {}), ["checkouts.kit.trustd"]);
			assert.isUndefined(config.checkouts?.kit?.trusted);
		}),
	);
});
