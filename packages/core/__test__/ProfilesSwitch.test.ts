import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { unknownPathsOf } from "../src/internal/unknownPaths.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";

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
