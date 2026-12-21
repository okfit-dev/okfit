import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { unknownPathSource, unknownPathsOf } from "../src/internal/unknownPaths.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";

// `[bundle] profile` is a name (a built-in, or "none") or a table naming a `path` or a `package`.

const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);

describe("[bundle.profile] as a table", () => {
	it.effect("the string form keeps its meaning and the table form decodes with path or package", () =>
		Effect.gen(function* () {
			assert.strictEqual(
				(yield* decodeConfig({ bundle: { profile: "software-project" } })).bundle?.profile,
				"software-project",
			);
			assert.deepStrictEqual(
				(yield* decodeConfig({ bundle: { profile: { path: "profiles/recipes" } } })).bundle?.profile,
				{ path: "profiles/recipes" },
			);
			assert.deepStrictEqual(
				(yield* decodeConfig({ bundle: { profile: { package: "@acme/okfit-profile" } } })).bundle?.profile,
				{ package: "@acme/okfit-profile" },
			);
		}),
	);

	it.effect("a table value of the wrong type is refused", () =>
		Effect.gen(function* () {
			for (const profile of [{ path: 3 }, { package: ["x"] }, 7, true]) {
				const error = yield* Effect.flip(decodeConfig({ bundle: { profile } }));
				assert.isString(String(error));
			}
		}),
	);

	it("names a key of the table that is neither path nor package, in file order, and nothing else", () => {
		const found = unknownPathsOf({ bundle: { profile: { path: "p", version: "1", "a.b": 2 } } });
		assert.deepStrictEqual(Object.keys(found), ["bundle.profile.version", 'bundle.profile."a.b"']);
		assert.deepStrictEqual(unknownPathSource('bundle.profile."a.b"'), ["bundle", "profile", "a.b"]);
		// control: the string form, the known keys and a bundle with no profile name nothing
		assert.deepStrictEqual(unknownPathsOf({ bundle: { profile: "none" } }), {});
		assert.deepStrictEqual(unknownPathsOf({ bundle: { profile: { path: "p", package: "q" } } }), {});
		assert.deepStrictEqual(unknownPathsOf({ bundle: {} }), {});
	});

	it.effect("the decode drops the unknown key and records it under unknownPaths", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ bundle: { profile: { path: "p", version: "1" } } });
			assert.deepStrictEqual(config.bundle?.profile, { path: "p" });
			assert.deepStrictEqual(Object.keys(config.unknownPaths ?? {}), ["bundle.profile.version"]);
		}),
	);
});
