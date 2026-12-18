import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { Effect, Schema } from "effect";
import { Diagnostic, DiagnosticCode } from "../src/Diagnostic.js";
import { lintNamespaceTable } from "../src/LintTable.js";
import { declaredConstructor, okfitConfigFields } from "../src/OkfitConfig.js";
import { Profile } from "../src/Profile.js";

const recipesToml = readFileSync(new URL("./fixtures/profile/recipes.toml", import.meta.url), "utf8");
const decode = Schema.decodeUnknownEffect(Profile.Manifest);

/** The parts of the parsed recipes manifest a test edits. */
interface RawManifest {
	codes: Record<string, Record<string, unknown>>;
	checks: Record<string, Record<string, unknown>>;
}

/** The recipes manifest as a plain object, with `edit` applied to it. */
const manifest = (edit: (value: RawManifest) => void = () => {}) =>
	Effect.gen(function* () {
		const value = (yield* Toml.parse(recipesToml)) as unknown as RawManifest;
		edit(value);
		return value;
	});

describe("Profile.Manifest", () => {
	it.effect("decodes the spec's recipes example", () =>
		Effect.gen(function* () {
			const decoded = yield* decode(yield* manifest());
			assert.strictEqual(decoded.profile.name, "recipes");
			assert.strictEqual(decoded.profile.contract, 1);
			assert.strictEqual(decoded.profile.version, "0.3.0");
			assert.strictEqual(decoded.profile.checks, "./checks.js");
			assert.deepStrictEqual(decoded.types?.Recipe?.required, ["x-okfit-serves"]);
			assert.strictEqual(decoded.tags?.vegan?.description, "Contains no animal products.");
			assert.strictEqual(decoded.lint?.status_missing, "warn");
			assert.strictEqual(decoded.codes?.["missing-photo"]?.default, "warn");
			assert.deepStrictEqual(decoded.checks?.photos, {
				codes: ["missing-photo"],
				scope: "document",
				kind: "memoized",
				requires: ["disk"],
			});
			assert.deepStrictEqual(decoded.layout?.directories, [{ directory: "recipes", type: "Recipe" }]);
		}),
	);

	it.effect("needs only [profile] name and contract", () =>
		Effect.gen(function* () {
			const decoded = yield* decode({ profile: { name: "tiny", contract: 1 } });
			assert.strictEqual(decoded.profile.name, "tiny");
		}),
	);

	it.effect("refuses a namespace that is not a reference name", () =>
		Effect.gen(function* () {
			for (const name of ["Recipes", "r", "has/slash", "1recipes", "a".repeat(33)]) {
				const error = yield* Effect.flip(decode({ profile: { name, contract: 1 } }));
				assert.strictEqual(error._tag, "SchemaError", name);
			}
		}),
	);

	it.effect("represents a contract outside the supported range; Profile.supports is the loader's test", () =>
		Effect.gen(function* () {
			const future = yield* decode({ profile: { name: "future", contract: 2 } });
			assert.strictEqual(future.profile.contract, 2);
			assert.isFalse(Profile.supports(future.profile.contract));
			assert.isTrue(Profile.supports(1));
			assert.isFalse(Profile.supports(0));
			assert.deepStrictEqual(Profile.CONTRACT, { current: 1, supported: [1, 1] });
			const error = yield* Effect.flip(decode({ profile: { name: "bad", contract: 0 } }));
			assert.strictEqual(error._tag, "SchemaError");
			const fraction = yield* Effect.flip(decode({ profile: { name: "bad", contract: 1.5 } }));
			assert.strictEqual(fraction._tag, "SchemaError");
		}),
	);

	it.effect("admits a legacy code that is in the frozen table", () =>
		Effect.gen(function* () {
			const decoded = yield* decode({
				profile: { name: "software-project", contract: 1 },
				codes: { "publication-drift": { description: "x", default: "warn", legacy: true } },
			});
			assert.isTrue(decoded.codes?.["publication-drift"]?.legacy);
		}),
	);

	it.effect("refuses legacy = true on a code outside the frozen table", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.codes["missing-photo"]!.legacy = true;
					}),
				),
			);
			assert.strictEqual(error._tag, "SchemaError");
			assert.include(error.message, "missing-photo");
			assert.include(error.message, "legacy");
		}),
	);

	it.effect("refuses a check that names a code the manifest does not declare", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.checks.photos!.codes = ["missing-photo", "no-such-code"];
					}),
				),
			);
			assert.strictEqual(error._tag, "SchemaError");
			assert.include(error.message, "no-such-code");
		}),
	);

	it.effect("lets a check emit a core lint code without declaring it", () =>
		Effect.gen(function* () {
			const decoded = yield* decode(
				yield* manifest((value) => {
					value.checks.photos!.codes = ["missing-photo", "broken-links"];
				}),
			);
			assert.deepStrictEqual(decoded.checks?.photos?.codes, ["missing-photo", "broken-links"]);
		}),
	);

	it.effect("refuses a non-legacy code that spells a core code", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.codes["broken-links"] = { description: "x", default: "warn" };
					}),
				),
			);
			assert.include(error.message, "broken-links");
		}),
	);

	it.effect("refuses a code or check key that is not a local name", () =>
		Effect.gen(function* () {
			const slashCode = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.codes["recipes/photo"] = { description: "x", default: "warn" };
					}),
				),
			);
			assert.strictEqual(slashCode._tag, "SchemaError");
			const upperCheck = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.checks.Photos = { codes: ["missing-photo"], scope: "document", kind: "memoized" };
					}),
				),
			);
			assert.strictEqual(upperCheck._tag, "SchemaError");
		}),
	);

	it.effect("refuses an unknown scope, kind or required outside state, and an empty code list", () =>
		Effect.gen(function* () {
			const edits: ReadonlyArray<(value: RawManifest) => void> = [
				(value) => {
					value.checks.photos!.scope = "galaxy";
				},
				(value) => {
					value.checks.photos!.kind = "lazy";
				},
				(value) => {
					value.checks.photos!.requires = ["network"];
				},
				(value) => {
					value.checks.photos!.codes = [];
				},
			];
			for (const edit of edits) {
				const error = yield* Effect.flip(decode(yield* manifest(edit)));
				assert.strictEqual(error._tag, "SchemaError");
			}
		}),
	);
});

describe("Profile.Manifest, definitions it shares with OkfitConfig", () => {
	const constructorToml = readFileSync(new URL("./fixtures/profile/recipes-constructor.toml", import.meta.url), "utf8");

	it("takes its type, tag and lint tables from OkfitConfig's own fields, so a new key in them needs no edit here", () => {
		assert.strictEqual(Profile.Manifest.fields.types, okfitConfigFields.fields.types);
		assert.strictEqual(Profile.Manifest.fields.tags, okfitConfigFields.fields.tags);
		assert.strictEqual(Profile.Manifest.fields.lint, okfitConfigFields.fields.lint);
	});

	it.effect("accepts a [types.Recipe.constructor] table and a [lint.recipes] sub-table", () =>
		Effect.gen(function* () {
			const decoded = yield* decode(yield* Toml.parse(constructorToml));
			const recipe = declaredConstructor(decoded.types?.Recipe ?? {});
			assert.strictEqual(recipe?.file, "recipes/{slug}.md");
			assert.strictEqual(recipe?.options?.title?.required, true);
			assert.deepStrictEqual(recipe?.options?.course?.values, { starter: "First.", main: "Second." });
			assert.strictEqual(recipe?.options?.source?.kind, "path");
			assert.deepStrictEqual(recipe?.frontmatter, { status: "draft", course: "{course}", tags: ["recipe"] });
			assert.deepStrictEqual(lintNamespaceTable(decoded.lint, "recipes"), { missing_photo: "off" });
		}),
	);

	it.effect("refuses a constructor that names an option it does not declare", () =>
		Effect.gen(function* () {
			const raw = (yield* Toml.parse(constructorToml)) as unknown as {
				types: { Recipe: { constructor: { body: string } } };
			};
			raw.types.Recipe.constructor.body = "# {title}\n\n{difficulty}\n";
			const error = yield* Effect.flip(decode(raw));
			assert.strictEqual(error._tag, "SchemaError");
			assert.include(String(error), "difficulty");
		}),
	);
});

describe("Profile codes", () => {
	it("freezes the five legacy codes with their source and [lint] key", () => {
		assert.deepStrictEqual(Profile.LEGACY_CODES, {
			"publication-drift": { source: "core.lint", lintKey: "publication_drift" },
			"publication-orphan": { source: "core.lint", lintKey: "publication_orphan" },
			"project-missing": { source: "profile", lintKey: null },
			"project-multiple": { source: "profile", lintKey: null },
			"project-not-at-root": { source: "profile", lintKey: null },
		});
		assert.isTrue(Object.isFrozen(Profile.LEGACY_CODES));
	});

	it("tells a profile code from anything else", () => {
		assert.isTrue(Profile.isProfileCode("recipes/missing-photo"));
		assert.isTrue(Profile.isProfileCode("project-missing"));
		assert.isTrue(Profile.isProfileCode("publication-drift"));
		assert.isFalse(Profile.isProfileCode("broken-links"));
		assert.isFalse(Profile.isProfileCode("recipes"));
		assert.isFalse(Profile.isProfileCode("Recipes/x"));
		assert.isFalse(Profile.isProfileCode("recipes/"));
		assert.isFalse(Profile.isProfileCode("recipes/a/b"));
		assert.isFalse(Profile.isProfileCode(3));
	});

	it("qualifies a name under a namespace", () => {
		assert.strictEqual(Profile.qualify("recipes", "missing-photo"), "recipes/missing-photo");
	});

	it.effect("resolves a check's codes: declared are qualified, legacy and core stay bare", () =>
		Effect.gen(function* () {
			const decoded = yield* decode({
				profile: { name: "software-project", contract: 1 },
				codes: {
					"project-missing": { description: "x", default: "error", legacy: true },
					"missing-photo": { description: "x", default: "warn" },
				},
				checks: {
					project: { codes: ["project-missing", "missing-photo", "broken-links"], scope: "bundle", kind: "memoized" },
				},
			});
			assert.deepStrictEqual(Profile.resolveCodes(decoded, decoded.checks?.project?.codes ?? []), [
				"project-missing",
				"software-project/missing-photo",
				"broken-links",
			]);
		}),
	);

	it("names the report source by code", () => {
		assert.strictEqual(Profile.reportSource("broken-links"), "core.lint");
		assert.strictEqual(Profile.reportSource("frontmatter-unclosed"), "core.conformance");
		assert.strictEqual(Profile.reportSource("publication-drift"), "core.lint");
		assert.strictEqual(Profile.reportSource("project-missing"), "profile");
		assert.strictEqual(Profile.reportSource("recipes/missing-photo"), "profile");
	});

	it.effect("Diagnostic.code admits a profile code and nothing else new", () =>
		Effect.gen(function* () {
			const decodeCode = Schema.decodeUnknownEffect(DiagnosticCode);
			assert.strictEqual(yield* decodeCode("recipes/missing-photo"), "recipes/missing-photo");
			assert.strictEqual(yield* decodeCode("project-multiple"), "project-multiple");
			for (const bad of ["not-a-code", "Recipes/x", "recipes/", "/x", "a/b/c"]) {
				assert.strictEqual((yield* Effect.flip(decodeCode(bad)))._tag, "SchemaError", bad);
			}
			const made = Diagnostic.make({
				file: "recipes/soup.md",
				code: "recipes/missing-photo",
				severity: "warning",
				message: "no photo",
			});
			assert.strictEqual(made.code, "recipes/missing-photo");
			assert.isFalse(Diagnostic.isConformance(made));
		}),
	);
});
