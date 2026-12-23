import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { configUnknownKeyFindings } from "../src/internal/checks/config.js";
import { CHECKOUT_KEYS, unknownPathsOf } from "../src/internal/unknownPaths.js";
import { OkfitConfig as OkfitConfigCodec, okfitConfigDocumentFields } from "../src/OkfitConfig.js";

// `[profiles] allow_code` is the switch for the code of a profile that is not built in; `[checkouts.<name>] trusted` is
// the grant for a checkout. Both are booleans of the consumer's own config.

const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);

describe("[profiles] allow_code", () => {
	it.effect("decodes as a known table, not as an unknown top-level key", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ profiles: { allow_code: false } });
			assert.deepStrictEqual(config.profiles, { allow_code: false });
			assert.deepStrictEqual(config.extensions, {});
		}),
	);

	it.effect("a value that is not a boolean is refused", () =>
		Effect.gen(function* () {
			for (const allow_code of ["no", 0, null]) {
				const error = yield* Effect.flip(decodeConfig({ profiles: { allow_code } }));
				assert.isString(String(error));
			}
		}),
	);

	it("names a key of the table okfit does not read, so a misspelt switch is not silent", () => {
		assert.deepStrictEqual(Object.keys(unknownPathsOf({ profiles: { allow_cde: false, allow_code: true } })), [
			"profiles.allow_cde",
		]);
		// control: the known key and an absent table name nothing
		assert.deepStrictEqual(unknownPathsOf({ profiles: { allow_code: true } }), {});
		assert.deepStrictEqual(unknownPathsOf({}), {});
	});

	it.effect("the decode drops the unknown key and records it under unknownPaths", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ profiles: { allow_cde: false } });
			assert.deepStrictEqual(config.profiles, {});
			assert.deepStrictEqual(Object.keys(config.unknownPaths ?? {}), ["profiles.allow_cde"]);
		}),
	);
});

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

describe("the config-unknown-key message for a stray key under [profiles]", () => {
	it("says the switch was not applied", () => {
		const [message] = configUnknownKeyFindings([], ["profiles.allow_cod"]).map((found) => found.message);
		assert.include(message ?? "", "profiles.allow_cod");
		assert.include(message ?? "", "was not applied");
		assert.include(message ?? "", "allow_code");
		// code is off by default, so a stray key leaves it off unless allow_code = true is set
		assert.include(message ?? "", "profile code stays off unless [profiles] allow_code = true is set");
		assert.notInclude(message ?? "", "stays allowed");
		// control: another stray key's message does not claim a switch
		const [other] = configUnknownKeyFindings([], ["lint.brokn_links"]).map((found) => found.message);
		assert.notInclude(other ?? "", "was not applied");
	});
});

describe("the published schema's words about running profile code", () => {
	const descriptionsByTitle = (node: unknown, found: Map<string, string> = new Map()): Map<string, string> => {
		if (Array.isArray(node)) for (const each of node) descriptionsByTitle(each, found);
		else if (typeof node === "object" && node !== null) {
			const record = node as Record<string, unknown>;
			if (typeof record.title === "string" && typeof record.description === "string") {
				found.set(record.title, record.description);
			}
			for (const each of Object.values(record)) descriptionsByTitle(each, found);
		}
		return found;
	};

	it("each key that switches code on says the user must also grant the repository", () => {
		const titles = descriptionsByTitle(
			Schema.toJsonSchemaDocument(okfitConfigDocumentFields, { onExcessProperty: "error" }).schema,
		);
		for (const title of ["Allow profile code", "Trusted checkout", "Profile from a path or a package"]) {
			const description = titles.get(title) ?? "";
			assert.include(description, "`okfit trust`", title);
			assert.include(description, "OKFIT_TRUSTED_ROOTS", title);
		}
	});
});
