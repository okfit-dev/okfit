import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { Effect, Schema } from "effect";
import type { LintCode } from "../src/Diagnostic.js";
import { LintCode as LintCodeSchema } from "../src/Diagnostic.js";
import { unknownFamilyKeys, unknownLintKeys } from "../src/FamilyConfig.js";
import { unknownPathSource, unknownPathsOf } from "../src/internal/unknownPaths.js";
import { LintTable, lintKeyFor, lintNamespaceTable } from "../src/LintTable.js";
import type { NamespacedCode } from "../src/Namespace.js";
import type { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";

const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);
const declared = { "missing-photo": { default: "warn" as const }, "slow-render": { default: "info" as const } };

const withLint = (lint: OkfitConfig["lint"]): OkfitConfig => ({
	...OkfitConfigCodec.DEFAULTS,
	...(lint === undefined ? {} : { lint: { ...OkfitConfigCodec.DEFAULTS.lint, ...lint } }),
});

describe("severityFor, a plugin's code", () => {
	it("gives off for recipes/missing-photo under [lint.recipes] missing_photo = off", () => {
		const config = withLint({ recipes: { missing_photo: "off" } });
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "recipes/missing-photo", declared), "off");
	});

	it("gives the definition's default when the sub-table is silent", () => {
		assert.strictEqual(
			OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, "recipes/missing-photo", declared),
			"warning",
		);
		assert.strictEqual(
			OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, "recipes/slow-render", declared),
			"info",
		);
		const config = withLint({ recipes: { slow_render: "error" } });
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "recipes/missing-photo", declared), "warning");
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "recipes/slow-render", declared), "error");
	});

	it("reads only its own namespace's table", () => {
		const config = withLint({ other: { missing_photo: "off" } });
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "recipes/missing-photo", declared), "warning");
	});

	it("is error for a profile code nothing declares", () => {
		assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, "recipes/mystery"), "error");
	});

	it("is not fooled by a namespace named like an object prototype member", () => {
		assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, "constructor/anything", {}), "error");
	});

	it("is not fooled by a code whose local name is an object prototype member", () => {
		const config = withLint({ recipes: { missing_photo: "off" } });
		for (const local of ["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__"]) {
			const code = `recipes/${local}` as NamespacedCode;
			assert.strictEqual(OkfitConfigCodec.severityFor(config, code), "error", local);
			assert.strictEqual(OkfitConfigCodec.severityFor(config, code, { [local]: { default: "info" } }), "info", local);
			assert.strictEqual(OkfitConfigCodec.severityFor(config, code, {}), "error", local);
		}
		// control: an own key of the same table still wins
		const own = withLint({ recipes: { constructor: "off" } as Record<string, "off"> });
		assert.strictEqual(OkfitConfigCodec.severityFor(own, "recipes/constructor" as NamespacedCode), "off");
	});

	it("is error for a code with no namespace slash, which is no profile code", () => {
		const config = withLint({ recipes: { missing_photo: "off" } });
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "constructor" as NamespacedCode), "error");
		assert.strictEqual(
			OkfitConfigCodec.severityFor(config, "nonsense" as NamespacedCode, { nonsense: { default: "info" } }),
			"error",
		);
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "" as NamespacedCode), "error");
	});

	it("gives the plugin okfit's codes their declared default, a [lint.okfit] key over it, else error", () => {
		const config = OkfitConfigCodec.DEFAULTS;
		const defaults = {
			"project-missing": { default: "warn" as const },
			"publication-orphan": { default: "error" as const },
		};
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "okfit/project-missing"), "error");
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "okfit/project-missing", defaults), "warning");
		const set = withLint({ okfit: { project_missing: "off", publication_orphan: "info" } });
		assert.strictEqual(OkfitConfigCodec.severityFor(set, "okfit/project-missing", defaults), "off");
		assert.strictEqual(OkfitConfigCodec.severityFor(set, "okfit/publication-orphan", defaults), "info");
	});
});

describe("severityFor, every existing key", () => {
	const codes = LintCodeSchema.literals as ReadonlyArray<LintCode>;

	it("keeps today's answer for every lint code, with the new third argument present or not", () => {
		for (const code of codes) {
			const plain = OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, code);
			assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, code, declared), plain, code);
		}
		assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, "broken-links"), "warning");
		assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, "unknown-type"), "off");
		assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, "status-missing"), "off");
	});

	it("answers, for every lint code at the defaults, what the function did before profiles existed", () => {
		// The table was transcribed by hand from `LINT_KEY` and `DEFAULT_LINT` as they stood at 4477ec47 (before the lint
		// table gained sub-tables), not produced by running the old build: the default level of the code's key, as a
		// diagnostic severity, and `off` for `unknown-type` while no type is declared.
		const frozen = JSON.parse(
			readFileSync(new URL("./fixtures/severity-defaults.json", import.meta.url), "utf8"),
		) as Record<string, string>;
		assert.deepStrictEqual(Object.keys(frozen).sort(), [...codes].sort());
		for (const code of codes) {
			assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, code), frozen[code], code);
			assert.strictEqual(OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, code, declared), frozen[code], code);
		}
	});

	it("turns off exactly the code whose key is set to off, for every lint code in turn", () => {
		// `broken-links` and `missing-index` share a default, so the defaults alone cannot show a swapped key.
		for (const code of codes) {
			const key = code.replaceAll("-", "_");
			assert.isTrue(Object.hasOwn(LintTable.fields, key), `${code} has the key ${key}`);
			const config = withLint({ [key]: "off" });
			assert.strictEqual(OkfitConfigCodec.severityFor(config, code), "off", code);
			for (const other of codes) {
				if (other === code) continue;
				assert.strictEqual(
					OkfitConfigCodec.severityFor(config, other),
					OkfitConfigCodec.severityFor(OkfitConfigCodec.DEFAULTS, other),
					`${key} = off moved ${other}`,
				);
			}
		}
	});

	it("has no top-level key for the codes that were once bare: publication_drift and publication_orphan are not core keys", () => {
		for (const key of ["publication_drift", "publication_orphan"]) {
			assert.isFalse(Object.hasOwn(LintTable.fields, key), key);
			assert.isFalse(Object.hasOwn(OkfitConfigCodec.DEFAULTS.lint ?? {}, key), key);
		}
		for (const code of ["publication-drift", "publication-orphan"]) {
			assert.isFalse((LintCodeSchema.literals as ReadonlyArray<string>).includes(code), code);
		}
	});

	it("is unmoved by a sub-table beside the top-level keys", () => {
		const config = withLint({ broken_links: "error", recipes: { missing_photo: "off" } });
		assert.strictEqual(OkfitConfigCodec.severityFor(config, "broken-links"), "error");
	});
});

describe("[lint.<namespace>] in the config", () => {
	it.effect("decodes a sub-table beside the top-level keys, and encodes it back", () =>
		Effect.gen(function* () {
			const toml = ["[lint]", 'broken_links = "off"', "[lint.recipes]", 'missing_photo = "off"'].join("\n");
			const config = yield* decodeConfig(yield* Toml.parse(toml));
			assert.strictEqual(config.lint?.broken_links, "off");
			assert.deepStrictEqual(lintNamespaceTable(config.lint, "recipes"), { missing_photo: "off" });
			const encoded = yield* Schema.encodeEffect(OkfitConfigCodec)(config);
			assert.deepStrictEqual(encoded.lint, { broken_links: "off", recipes: { missing_photo: "off" } });
		}),
	);

	it.effect("refuses a level outside off, info, warn and error inside a sub-table", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(decodeConfig({ lint: { recipes: { missing_photo: "oof" } } }));
			assert.strictEqual(error._tag, "SchemaError");
		}),
	);

	it.effect("drops a stray scalar under [lint] exactly as before, whatever its value", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ lint: { broken_links: "off", some_typo: "off", other_typo: "nonsense" } });
			assert.deepStrictEqual(config.lint, { broken_links: "off" });
		}),
	);

	it.effect("merges sub-tables key by key", () =>
		Effect.gen(function* () {
			const base = yield* decodeConfig({ lint: { recipes: { missing_photo: "warn", slow_render: "info" } } });
			const override = yield* decodeConfig({ lint: { recipes: { missing_photo: "off" } } });
			const merged = OkfitConfigCodec.merge(base, override);
			assert.deepStrictEqual(lintNamespaceTable(merged.lint, "recipes"), { missing_photo: "off", slow_render: "info" });
		}),
	);
});

describe("OkfitConfig.unknownPaths, the keys under a known table that the wire dropped", () => {
	it.effect("records a stray scalar under [lint] as lint.<key>, in file order, whatever its value", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({
				lint: { broken_links: "off", brokn_links: "off", other_typo: "nonsense", stale: "info" },
			});
			assert.deepStrictEqual(config.unknownPaths, { "lint.brokn_links": true, "lint.other_typo": true });
			assert.deepStrictEqual(Object.keys(config.unknownPaths ?? {}), ["lint.brokn_links", "lint.other_typo"]);
			assert.deepStrictEqual(config.lint, { broken_links: "off", stale: "info" });
		}),
	);

	it.effect("quotes a key that is not a plain word, so one dotted path stays one key", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ lint: { "a.b": "off", "with space": "off", "ok-key_1": "off" } });
			assert.deepStrictEqual(Object.keys(config.unknownPaths ?? {}), [
				'lint."a.b"',
				'lint."with space"',
				"lint.ok-key_1",
			]);
		}),
	);

	it.effect("records nothing for a correct [lint] and a [lint.<namespace>] table, and sets no key", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ lint: { broken_links: "off", recipes: { missing_photo: "off" } } });
			assert.isFalse(Object.hasOwn(config, "unknownPaths"));
			assert.isFalse(Object.hasOwn(yield* decodeConfig({}), "unknownPaths"));
		}),
	);

	it.effect("is never written back: the encoded table has no such key and the stray stays dropped", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ lint: { broken_links: "off", brokn_links: "off" } });
			const encoded = yield* Schema.encodeEffect(OkfitConfigCodec)(config);
			assert.deepStrictEqual(encoded, { lint: { broken_links: "off" } });
			assert.isFalse(Object.hasOwn(config.extensions, "unknownPaths"));
		}),
	);

	it.effect("leaves a top-level key spelt unknownPaths an ordinary unknown key, and sets no record for it", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({ unknownPaths: ["x"] });
			assert.isFalse(Object.hasOwn(config, "unknownPaths"));
			assert.deepStrictEqual({ ...config.extensions }, { unknownPaths: ["x"] });
			assert.deepStrictEqual(yield* Schema.encodeEffect(OkfitConfigCodec)(config), { unknownPaths: ["x"] });
		}),
	);

	it.effect("unions across layers in the merge, and survives the merge over the defaults", () =>
		Effect.gen(function* () {
			const project = yield* decodeConfig({ lint: { typo_a: "off" } });
			const local = yield* decodeConfig({ lint: { typo_b: "off" } });
			assert.deepStrictEqual(OkfitConfigCodec.merge(OkfitConfigCodec.DEFAULTS, project).unknownPaths, {
				"lint.typo_a": true,
			});
			assert.deepStrictEqual(OkfitConfigCodec.merge(project, local).unknownPaths, {
				"lint.typo_a": true,
				"lint.typo_b": true,
			});
		}),
	);
});

describe("unknownPathsOf, the one walker over a raw config table", () => {
	it("names what the wire would drop, and nothing for a value that is not a table or has none", () => {
		assert.deepStrictEqual(unknownPathsOf({ lint: { brokn_links: "off", recipes: { x: "off" }, stale: "info" } }), {
			"lint.brokn_links": true,
		});
		assert.deepStrictEqual(unknownPathsOf({}), {});
		assert.deepStrictEqual(unknownPathsOf({ lint: "off" }), {});
		assert.deepStrictEqual(unknownPathsOf("not a table"), {});
	});
});

describe("unknownPathSource, the inverse of a record key's quoting", () => {
	it("reads back the raw path of every key the walker writes, whatever its characters", () => {
		for (const stray of ["brokn_links", "a.b", 'q"uote', "back\\slash", "", "ünï", "dot.", ".dot", 'a\\"b.']) {
			const [recorded] = Object.keys(unknownPathsOf({ lint: { [stray]: "off" } }));
			assert.deepStrictEqual(unknownPathSource(recorded as string), ["lint", stray]);
		}
		assert.deepStrictEqual(unknownPathSource("lint"), ["lint"]);
	});
});

describe("lintKeyFor", () => {
	it("spells a local code name as its snake_case key", () => {
		assert.strictEqual(lintKeyFor("missing-photo"), "missing_photo");
		assert.strictEqual(lintKeyFor("a"), "a");
	});
});

describe("lintNamespaceTable", () => {
	it("is undefined for a core key, an absent namespace and a prototype member", () => {
		const lint = withLint({ recipes: { missing_photo: "off" } }).lint;
		assert.isUndefined(lintNamespaceTable(lint, "broken_links"));
		assert.isUndefined(lintNamespaceTable(lint, "cooking"));
		assert.isUndefined(lintNamespaceTable(lint, "constructor"));
		assert.isUndefined(lintNamespaceTable(undefined, "recipes"));
	});
});

describe("unknownLintKeys", () => {
	const recipes = [{ name: "recipes", codes: ["missing-photo", "slow-render"], styles: [], profiles: ["cookbook"] }];

	it("reports nothing for a plugin's declared keys and for core keys", () => {
		const lint = withLint({ broken_links: "off", recipes: { missing_photo: "off", slow_render: "warn" } }).lint;
		assert.deepStrictEqual(unknownLintKeys(lint, recipes), []);
	});

	it("reports a key the plugin declares no code for, with its path", () => {
		const lint = withLint({ recipes: { missing_photo: "off", missing_foto: "off" } }).lint;
		const problems = unknownLintKeys(lint, recipes);
		assert.strictEqual(problems.length, 1);
		assert.deepStrictEqual(problems[0]?.path, ["lint", "recipes", "missing_foto"]);
		assert.include(problems[0]?.message, 'Unknown config key "lint.recipes.missing_foto"');
		assert.include(problems[0]?.message, "missing_photo");
	});

	it("reports a table for a namespace that is no plugin's of the bundle, once", () => {
		const lint = withLint({ cooking: { a: "off", b: "off" } }).lint;
		const problems = unknownLintKeys(lint, recipes);
		assert.strictEqual(problems.length, 1);
		assert.deepStrictEqual(problems[0]?.path, ["lint", "cooking"]);
		assert.include(problems[0]?.message, 'Unknown config key "lint.cooking"');
		assert.include(problems[0]?.message, '"recipes"');
	});

	it("reports every table when the bundle has no plugin", () => {
		const lint = withLint({ recipes: { missing_photo: "off" } }).lint;
		const problems = unknownLintKeys(lint, undefined);
		assert.strictEqual(problems.length, 1);
		assert.include(problems[0]?.message, "no plugin");
	});

	it("reports a stray scalar left under [lint] by a plugin's definition", () => {
		const problems = unknownLintKeys({ stray: "off" } as OkfitConfig["lint"], recipes);
		assert.deepStrictEqual(
			problems.map((problem) => problem.path),
			[["lint", "stray"]],
		);
	});

	it("reports nothing for an absent [lint]", () => {
		assert.deepStrictEqual(unknownLintKeys(undefined, recipes), []);
	});
});

describe("unknownFamilyKeys", () => {
	const recipes = [{ name: "recipes", codes: ["missing-photo"], styles: [], profiles: ["cookbook"] }];
	const reported = (config: Pick<OkfitConfig, "lint" | "overrides">, given: typeof recipes | undefined) =>
		unknownFamilyKeys(config, given).map(({ path }) => path.join("."));
	const pathsOf = (config: Pick<OkfitConfig, "lint" | "overrides">) => reported(config, recipes);

	it("takes a core-owned family's table with or without a plugin, default included", () => {
		const config = { lint: { markdown: { default: "warn", line_length: "off" } } } as const;
		assert.deepStrictEqual(reported(config, recipes), []);
		assert.deepStrictEqual(reported(config, undefined), []);
	});

	it("reports a key of the family no rule alias can be spelt as, with the spelling to use", () => {
		const found = unknownFamilyKeys({ lint: { markdown: { "line-length": "off", MD013: "off" } } }, recipes);
		assert.deepStrictEqual(
			found.map(({ path }) => path.at(-1)),
			["line-length", "MD013"],
		);
		assert.include(found[0]?.message, 'Unknown config key "lint.markdown.line-length"');
		assert.include(found[0]?.message, '"line_length"');
		// No alias is spelt with a capital, so there is no one spelling to offer.
		assert.notInclude(found[1]?.message, '"MD013"');
	});

	it("reports default in a plugin's table, where it sets nothing", () => {
		const [found] = unknownFamilyKeys({ lint: { recipes: { default: "off" } } }, recipes);
		assert.deepStrictEqual(found?.path, ["lint", "recipes", "default"]);
		assert.include(found?.message, "[lint.markdown]");
	});

	it("reports a namespace okfit holds and does not own yet", () => {
		assert.deepStrictEqual(pathsOf({ lint: { security: { default: "off" } } }), ["lint.security"]);
	});

	it("judges each override's table and gives its whole path", () => {
		const overrides = {
			b: { files: ["x"], lint: { cooking: { a: "off" } } },
			a: { files: ["x"], lint: { recipes: { nope: "off" } } },
			c: { files: ["x"] },
		} as const;
		assert.deepStrictEqual(pathsOf({ overrides }), ["overrides.a.lint.recipes.nope", "overrides.b.lint.cooking"]);
		assert.include(
			unknownFamilyKeys({ overrides }, recipes)[0]?.message,
			'Unknown config key "overrides.a.lint.recipes.nope"',
		);
		// The base table comes first, whatever the ids.
		assert.deepStrictEqual(pathsOf({ lint: { cooking: { a: "off" } }, overrides })[0], "lint.cooking");
	});

	it("says what to write for a table with the name of a plugin's profile, at the base and in an override", () => {
		const okfit = [{ name: "okfit", codes: ["publication-drift"], styles: [], profiles: ["software-project"] }];
		const lint = { "software-project": { publication_drift: "off", other: "off" } } as const;
		const told = unknownFamilyKeys({ lint, overrides: { a: { files: ["x"], lint } } }, okfit);
		assert.deepStrictEqual(
			told.map(({ message }) => message),
			["lint.software-project", "overrides.a.lint.software-project"].map(
				(at) =>
					`Unknown config key "${at}": the codes of the profile "software-project" have the name of its plugin, so write [lint.okfit]`,
			),
		);
		// And the table sets no level.
		const codes = { "publication-drift": { default: "error" } } as const;
		assert.strictEqual(OkfitConfigCodec.severityFor(withLint(lint), "okfit/publication-drift", codes), "error");
	});

	it("quotes a dotted key, as unknownPaths does, and shows any key on one short plain line", () => {
		const [dotted] = unknownFamilyKeys({ lint: { recipes: { "a.b": "off" } } }, recipes);
		assert.deepStrictEqual(dotted?.path, ["lint", "recipes", "a.b"]);
		assert.include(dotted?.message, JSON.stringify('lint.recipes."a.b"'));
		for (const table of ["recipes", "markdown"]) {
			const [hostile] = unknownFamilyKeys({ lint: { [table]: { "a\u001b[31m\nb\u202e": "off" } } }, recipes);
			for (const hidden of ["\u001b", "\n", "\u202e"]) assert.notInclude(hostile?.message, hidden);
			const [long] = unknownFamilyKeys({ lint: { [table]: { ["k".repeat(10_000)]: "off" } } }, recipes);
			assert.isBelow(long?.message.length ?? 0, 500);
		}
	});
});
