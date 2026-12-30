import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { replacedKeyMessages, unknownConfigKeys } from "../src/internal/checks/config.js";
import { unknownPathsOf } from "../src/internal/unknownPaths.js";
import { OkfitConfig as OkfitConfigCodec, okfitConfigDocumentFields } from "../src/OkfitConfig.js";

// A config written for a form okfit no longer reads (a `[bundle.profile]` table, a `[profiles]` table) still loads, and
// says what to write now.

const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);
const toldBy = (raw: Record<string, unknown>) => Effect.map(decodeConfig(raw), (config) => unknownConfigKeys(config));

describe("a [bundle.profile] table", () => {
	it.effect("loads whatever it holds, and names no profile", () =>
		Effect.gen(function* () {
			for (const profile of [
				{ path: "profiles/recipes" },
				{ package: "@acme/okfit-recipes" },
				{ path: "a", package: "b" },
				{ path: 3, package: ["x"] },
				{ version: "1" },
				{},
			]) {
				const config = yield* decodeConfig({ bundle: { path: "okf", profile } });
				assert.deepStrictEqual(config.bundle, { path: "okf" });
				assert.isUndefined(config.unknownPaths);
				assert.lengthOf(replacedKeyMessages(config), 1);
			}
		}),
	);

	it.effect("is one finding, with the path or the package to declare as a plugin", () =>
		Effect.gen(function* () {
			for (const [profile, declared] of [
				[{ path: "profiles/recipes" }, 'path = "profiles/recipes/<module>.js"'],
				[{ path: "profiles/recipes/" }, 'path = "profiles/recipes/<module>.js"'],
				[{ path: "profiles/recipes/okfit-profile.toml" }, 'path = "profiles/recipes/<module>.js"'],
				[{ path: "okfit-profile.toml" }, 'path = "<module>.js"'],
				[{ package: "@acme/okfit-recipes" }, 'package = "@acme/okfit-recipes"'],
				[{}, "its path or package"],
			] as const) {
				const [told = "", ...rest] = yield* toldBy({ bundle: { profile } });
				assert.lengthOf(rest, 0);
				assert.include(told, `[plugins.<name>] with ${declared}`);
				assert.include(told, '[bundle] profile = "<name>/<profile>"');
			}
		}),
	);

	it.effect("shows a hostile path on one plain line", () =>
		Effect.gen(function* () {
			const [told = ""] = yield* toldBy({ bundle: { profile: { path: "a\u202eb\nc" } } });
			assert.notInclude(told, "\u202e");
			assert.notInclude(told, "\n");
		}),
	);

	it.effect("leaves a name as it was, and any other value refused", () =>
		Effect.gen(function* () {
			for (const profile of ["software-project", "none", "recipes/home"]) {
				const config = yield* decodeConfig({ bundle: { profile } });
				assert.strictEqual(config.bundle?.profile, profile);
				assert.isUndefined(config.replaced);
			}
			for (const profile of [7, true, ["x"]]) yield* Effect.flip(decodeConfig({ bundle: { profile } }));
		}),
	);
});

describe("a [profiles] table", () => {
	it.effect("keeps its refusal, and says how to write it now", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ profiles: { allow_code: false } });
			assert.deepStrictEqual(config.replaced, { allow_code: false });
			assert.deepStrictEqual(config.extensions, {});
			const [told = "", ...rest] = unknownConfigKeys(config);
			assert.lengthOf(rest, 0);
			assert.include(told, "write load_plugins = false");
		}),
	);

	it.effect("reads a mistyped switch as the refusal it may be, and never fails", () =>
		Effect.gen(function* () {
			for (const allow_code of ["no", 0, null, "true"]) {
				assert.deepStrictEqual((yield* decodeConfig({ profiles: { allow_code } })).replaced, { allow_code: false });
			}
		}),
	);

	it.effect("says that allow_code = true does nothing", () =>
		Effect.gen(function* () {
			const [told = "", ...rest] = yield* toldBy({ profiles: { allow_code: true } });
			assert.lengthOf(rest, 0);
			assert.include(told, "does nothing");
			assert.include(told, "Delete it");
		}),
	);

	it.effect("names a key it never had, and a table that says nothing", () =>
		Effect.gen(function* () {
			for (const [profiles, key] of [
				[{ allow_cod: false }, "profiles.allow_cod"],
				[{}, "profiles"],
				["no table", "profiles"],
			] as const) {
				const config = yield* decodeConfig({ profiles });
				assert.isUndefined(config.replaced);
				const [told = "", ...rest] = unknownConfigKeys(config);
				assert.lengthOf(rest, 0);
				assert.include(told, `Unknown config key "${key}"`);
				assert.include(told, "it keeps no plugin off");
				assert.include(told, "load_plugins = false");
			}
			assert.deepStrictEqual(Object.keys(unknownPathsOf({ profiles: { allow_code: true } })), []);
		}),
	);
});

describe("a [styles] table", () => {
	it.effect("gives one finding that names plugins, whatever it holds, and no style", () =>
		Effect.gen(function* () {
			for (const styles of [
				{ own: { rules: { avoid: { phrases: { simply: { use: "" } } } } } },
				{ a: {}, b: 7 },
				{},
				7,
			]) {
				const config = yield* decodeConfig({ styles });
				assert.deepStrictEqual(config.replaced, { styles: true });
				assert.deepStrictEqual(config.extensions, {});
				const [told = "", ...rest] = unknownConfigKeys(config);
				assert.lengthOf(rest, 0);
				for (const words of [
					"[styles] is not read",
					"definePlugin",
					"[plugins.<name>]",
					'<name>/<style>"',
					'extends = "okfit/plain"',
				]) {
					assert.include(told, words);
				}
			}
		}),
	);
});

describe("the evidence of an old form", () => {
	it.effect("is merged over the layers and never written back", () =>
		Effect.gen(function* () {
			const project = yield* decodeConfig({ bundle: { profile: { path: "p" } }, profiles: { allow_code: true } });
			const local = yield* decodeConfig({ profiles: { allow_code: false } });
			const merged = OkfitConfigCodec.merge(project, local);
			assert.deepStrictEqual(merged.replaced, { profile: { path: "p" }, allow_code: false });
			assert.deepStrictEqual(yield* Schema.encodeEffect(OkfitConfigCodec)(merged), { bundle: {} });
		}),
	);

	it.effect("is not a key a file can write", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ replaced: { allow_code: false } });
			assert.isUndefined(config.replaced);
			assert.deepStrictEqual(Object.keys(config.extensions), ["replaced"]);
		}),
	);

	it("is in no published schema", () => {
		const text = JSON.stringify(Schema.toJsonSchemaDocument(okfitConfigDocumentFields, { onExcessProperty: "error" }));
		for (const gone of [
			"allow_code",
			'"styles"',
			"okfit-profile",
			'"replaced"',
			"okfit trust",
			"OKFIT_TRUSTED_ROOTS",
		]) {
			assert.notInclude(text, gone);
		}
	});

	it("names the module below the old path, whatever slashes end it, in time linear in its length", () => {
		const said = (path: string): string => replacedKeyMessages({ replaced: { profile: { path } } })[0] ?? "";
		for (const path of [
			"tools/recipes",
			"tools/recipes///",
			"tools/recipes/okfit-profile.toml",
			"tools/recipes//okfit-profile.toml",
		]) {
			assert.include(said(path), "tools/recipes/<module>.js", path);
		}
		for (const path of ["okfit-profile.toml", "/", ""]) assert.notInclude(said(path), "/<module>.js", path);
		// Backtracking from every slash of a run that does not end the path takes tens of seconds at this length.
		const started = performance.now();
		said(`${"/".repeat(300_000)}x`);
		assert.isBelow(performance.now() - started, 1000);
	});
});
