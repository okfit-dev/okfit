import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { unknownPathsOf } from "../src/internal/unknownPaths.js";
import { OkfitConfig as OkfitConfigCodec, okfitConfigDocumentFields } from "../src/OkfitConfig.js";

const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec, { errors: "all" });

/** The config with one `[plugins.<name>]` table. */
const withPlugin = (declaration: unknown, name = "recipes") => decodeConfig({ plugins: { [name]: declaration } });

/** The message `[plugins.recipes]` is refused with. */
const refusal = (declaration: unknown, name?: string) =>
	Effect.map(Effect.flip(withPlugin(declaration, name)), (error) => error.message);

describe("[plugins.<name>]", () => {
	it.effect("decodes a package and a path, beside the forms a profile has today", () =>
		Effect.gen(function* () {
			const plugins = {
				recipes: {
					package: "@okfit/recipes",
					version: "1.2.0",
					registry: "https://npm.example.com/",
					types: ["Recipe"],
					tags: ["vegan"],
				},
				"house-rules": { path: "tools/house-rules.ts" },
				installed: { package: "okfit-plugin" },
			};
			const config = yield* decodeConfig({
				plugins,
				load_plugins: false,
				bundle: { profile: "recipes/home" },
			});
			assert.deepStrictEqual<unknown>(config.plugins, plugins);
			assert.strictEqual(config.load_plugins, false);
			assert.strictEqual(config.bundle?.profile, "recipes/home");
			assert.deepStrictEqual(config.extensions, {});
			assert.isUndefined(config.unknownPaths);
		}),
	);

	it.effect("takes exactly one of package and path", () =>
		Effect.gen(function* () {
			for (const declaration of [{}, { types: ["Recipe"] }, { package: "okfit-plugin", path: "a.ts" }]) {
				assert.include(yield* refusal(declaration), "exactly one of `package` and `path`");
			}
		}),
	);

	it.effect("takes an exact version alone, and says that ranges are not supported yet", () =>
		Effect.gen(function* () {
			for (const version of ["1.2.0", "0.1.0-rc.1", "2.0.0+build.5"]) {
				assert.strictEqual(
					(yield* withPlugin({ package: "okfit-plugin", version })).plugins?.recipes?.version,
					version,
				);
			}
			for (const version of ["^1.2.0", "~1.2.0", "1.x", "1.2", "latest", "v1.2.0", ">=1.0.0 <2.0.0", "*", ""]) {
				const message = yield* refusal({ package: "okfit-plugin", version });
				assert.include(message, "not supported yet", version);
				assert.include(message, JSON.stringify(version));
			}
		}),
	);

	it.effect("refuses version and registry beside a path", () =>
		Effect.gen(function* () {
			assert.include(yield* refusal({ path: "a.ts", version: "1.2.0" }), "`version`");
			assert.include(yield* refusal({ path: "a.ts", registry: "https://npm.example.com" }), "`registry`");
		}),
	);

	it.effect("takes a relative path to a module", () =>
		Effect.gen(function* () {
			for (const path of ["a.ts", "tools/a.mts", "./a.js", "../shared/a.mjs"]) {
				assert.strictEqual((yield* withPlugin({ path })).plugins?.recipes?.path, path);
			}
			for (const path of ["/etc/a.ts", "C:\\a.ts", "\\\\host\\a.ts"]) {
				assert.include(yield* refusal({ path }), "relative to the project root", path);
			}
			for (const path of ["tools", "a.cjs", "a.tsx", "a.json", "a.ts/", ".ts2", ""]) {
				assert.include(yield* refusal({ path }), ".mjs", path);
			}
			const hidden = `a${String.fromCodePoint(0x202e)}.ts`;
			const message = yield* refusal({ path: hidden });
			assert.include(message, "<U+202E>");
			assert.notInclude(message, hidden);
		}),
	);

	it.effect("takes an npm package's name, and nothing that could be a path or a specifier", () =>
		Effect.gen(function* () {
			for (const name of ["okfit-plugin", "@scope/some.plugin", "a"]) {
				assert.strictEqual((yield* withPlugin({ package: name })).plugins?.recipes?.package, name);
			}
			for (const name of [
				"",
				"../evil",
				"@scope",
				"@scope/../x",
				"a/b",
				"a@1.2.0",
				"npm:a",
				"file:a",
				".hidden",
				"A B",
			]) {
				assert.include(yield* refusal({ package: name }), "npm package", name);
			}
		}),
	);

	it.effect("takes an http or https registry that holds no credentials", () =>
		Effect.gen(function* () {
			for (const registry of ["npm.example.com", "file:///srv/npm", "https://user:pass@npm.example.com/", ""]) {
				const message = yield* refusal({ package: "okfit-plugin", registry });
				assert.include(message, "registry", registry);
				assert.notInclude(message, "pass@");
			}
			for (const registry of [
				"https://npm.example.com/?token=s3cret",
				"https://npm.example.com/#s3cret",
				"https://npm.example.com/?",
			]) {
				const message = yield* refusal({ package: "okfit-plugin", registry });
				assert.include(message, "query", registry);
				assert.notInclude(message, "s3cret");
			}
		}),
	);

	it.effect("holds the key to a plugin's own name", () =>
		Effect.gen(function* () {
			for (const name of ["Recipes", "r", "a/b", "none", "okfit", "markdown", "stale"]) {
				assert.isString(yield* refusal({ path: "a.ts" }, name), name);
			}
			const config = yield* withPlugin({ path: "a.ts" }, "constructor");
			assert.isTrue(Object.hasOwn(config.plugins ?? {}, "constructor"));
			assert.isFalse(Object.hasOwn(config.plugins ?? {}, "toString"));
		}),
	);

	it.effect("names a key it does not read, and drops it", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ plugins: { recipes: { path: "a.ts", typs: ["Recipe"] } } });
			assert.deepStrictEqual(config.plugins, { recipes: { path: "a.ts" } });
			assert.deepStrictEqual(Object.keys(config.unknownPaths ?? {}), ["plugins.recipes.typs"]);
			// Control: every key the schema declares names nothing.
			const all = { package: 1, version: 1, registry: 1, path: 1, types: 1, tags: 1 };
			assert.deepStrictEqual(unknownPathsOf({ plugins: { recipes: all, other: "no table" } }), {});
		}),
	);

	it("a later layer's declaration of a plugin replaces the whole of an earlier one's", () => {
		const project = {
			plugins: { recipes: { package: "@okfit/recipes", version: "1.2.0" }, other: { path: "o.ts" } },
			extensions: {},
		};
		const local = { plugins: { recipes: { path: "../recipes/src/index.ts" } }, extensions: {} };
		assert.deepStrictEqual(OkfitConfigCodec.merge(project, local).plugins, {
			recipes: { path: "../recipes/src/index.ts" },
			other: { path: "o.ts" },
		});
		assert.deepStrictEqual(OkfitConfigCodec.merge({ extensions: {} }, local).plugins, local.plugins);
		assert.deepStrictEqual(OkfitConfigCodec.merge(project, { extensions: {} }).plugins, project.plugins);
	});
});

describe("load_plugins", () => {
	it.effect("is a boolean", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* decodeConfig({ load_plugins: true })).load_plugins, true);
			assert.isString((yield* Effect.flip(decodeConfig({ load_plugins: "no" }))).message);
		}),
	);
});

describe("[plugins] in the published schema", () => {
	it("tells an editor what a name, a package and a path look like", () => {
		const { properties } = Schema.toJsonSchemaDocument(okfitConfigDocumentFields, { onExcessProperty: "error" })
			.schema as { properties: Record<string, Record<string, unknown>> };
		const plugins = properties.plugins as {
			description?: string;
			propertyNames: { pattern?: string; description?: string };
			additionalProperties: { properties: Record<string, { description?: string; pattern?: string }> };
		};
		assert.isString(plugins.description);
		assert.isString(plugins.propertyNames.pattern);
		assert.isString(plugins.propertyNames.description);
		const fields = plugins.additionalProperties.properties;
		assert.deepStrictEqual(Object.keys(fields), ["package", "version", "registry", "path", "types", "tags"]);
		for (const [name, field] of Object.entries(fields)) assert.isString(field.description, name);
		assert.isString(fields.package?.pattern);
		assert.isString(fields.path?.pattern);
		assert.isString(properties.load_plugins?.description);
	});
});
