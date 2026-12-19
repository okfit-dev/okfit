import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { Effect, Path, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { Check } from "../src/Check.js";
import { Diagnostic, DiagnosticCode, DiagnosticRange } from "../src/Diagnostic.js";
import { Facts } from "../src/Facts.js";
import { LintTable, lintNamespaceTable } from "../src/LintTable.js";
import { okfitConfigFields } from "../src/OkfitConfig.js";
import type { ProfileApi } from "../src/Profile.js";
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
	const scaffoldToml = readFileSync(new URL("./fixtures/profile/recipes-scaffold.toml", import.meta.url), "utf8");

	it("takes its type, tag and lint tables from OkfitConfig's own fields, so a new key in them needs no edit here", () => {
		assert.strictEqual(Profile.Manifest.fields.types, okfitConfigFields.fields.types);
		assert.strictEqual(Profile.Manifest.fields.tags, okfitConfigFields.fields.tags);
		assert.strictEqual(Profile.Manifest.fields.lint, okfitConfigFields.fields.lint);
	});

	it.effect("accepts a [types.Recipe.scaffold] table and a [lint.recipes] sub-table", () =>
		Effect.gen(function* () {
			const decoded = yield* decode(yield* Toml.parse(scaffoldToml));
			const recipe = decoded.types?.Recipe?.scaffold;
			assert.strictEqual(recipe?.file, "recipes/{slug}.md");
			assert.strictEqual(recipe?.options?.title?.required, true);
			assert.deepStrictEqual(recipe?.options?.course?.values, { starter: "First.", main: "Second." });
			assert.strictEqual(recipe?.options?.source?.kind, "path");
			assert.deepStrictEqual(recipe?.frontmatter, { status: "draft", course: "{course}", tags: ["recipe"] });
			assert.deepStrictEqual(lintNamespaceTable(decoded.lint, "recipes"), { missing_photo: "off" });
		}),
	);

	it.effect("refuses a scaffold that names an option it does not declare", () =>
		Effect.gen(function* () {
			const raw = (yield* Toml.parse(scaffoldToml)) as unknown as {
				types: { Recipe: { scaffold: { body: string } } };
			};
			raw.types.Recipe.scaffold.body = "# {title}\n\n{difficulty}\n";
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

/** The problems `Profile.decodeManifest` reports for `input`, as `path: message` lines. */
const problemsOf = (input: unknown): ReadonlyArray<string> => {
	const result = Profile.decodeManifest(input);
	if (Result.isSuccess(result)) return [];
	return result.failure.map((problem) => `${problem.path.join(".")}: ${problem.message}`);
};

describe("Profile.Manifest, the rest of the default profile's content", () => {
	it.effect("holds [bundle] non_concepts and docs presets, and decodeManifest keeps them intact", () =>
		Effect.gen(function* () {
			const raw = yield* manifest((value) => {
				Object.assign(value, {
					bundle: { non_concepts: ["**/README.md", "**/AGENTS.md"] },
					docs_presets: [
						{
							name: "npm-package",
							description: "A single package.",
							additive: false,
							surfaces: [
								{
									file: "surfaces/readme.md",
									frontmatter: { type: "Surface", status: "draft", "x-okfit-kind": "readme" },
									body: "# readme\n",
								},
							],
						},
					],
				});
			});
			const result = Profile.decodeManifest(raw);
			assert.isTrue(Result.isSuccess(result), JSON.stringify(Result.isFailure(result) ? result.failure : ""));
			if (Result.isFailure(result)) return;
			assert.deepStrictEqual(result.success.bundle, { non_concepts: ["**/README.md", "**/AGENTS.md"] });
			assert.strictEqual(result.success.docs_presets?.[0]?.name, "npm-package");
			assert.strictEqual(result.success.docs_presets?.[0]?.surfaces[0]?.frontmatter["x-okfit-kind"], "readme");
		}),
	);

	it.effect("takes non_concepts from OkfitConfig's own field, and refuses the profile-owned bundle keys", () =>
		Effect.gen(function* () {
			const raw = yield* manifest((value) => {
				Object.assign(value, { bundle: { name: "x", path: "okf", profile: "none", non_concepts: ["["] } });
			});
			const problems = problemsOf(raw);
			assert.isTrue(
				problems.some((line) => line.startsWith("bundle.name:")),
				problems.join("\n"),
			);
			assert.isTrue(problems.some((line) => line.startsWith("bundle.path:")));
			assert.isTrue(problems.some((line) => line.startsWith("bundle.profile:")));
			assert.isTrue(problems.some((line) => line.startsWith("bundle.non_concepts")));
		}),
	);
});

describe("Profile.Manifest, the namespace", () => {
	it.effect("refuses a namespace that is a core [lint] key, and the none sentinel, naming the reason", () =>
		Effect.gen(function* () {
			const stale = yield* Effect.flip(decode({ profile: { name: "stale", contract: 1 } }));
			assert.include(stale.message, "[lint]");
			assert.include(stale.message, "stale");
			const none = yield* Effect.flip(decode({ profile: { name: "none", contract: 1 } }));
			assert.include(none.message, "none");
			assert.include(none.message, "[bundle] profile");
		}),
	);

	it.effect("still admits an ordinary namespace", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* decode({ profile: { name: "recipes", contract: 1 } })).profile.name, "recipes");
			// The pattern admits hyphens, so a hyphenated name cannot spell a snake_case [lint] key.
			assert.strictEqual(
				(yield* decode({ profile: { name: "broken-links", contract: 1 } })).profile.name,
				"broken-links",
			);
		}),
	);
});

/** The namespaces core holds, besides `none` and the bare core `[lint]` keys (`stale`). */
const HELD = ["core", "okf", "okfit", "markdown", "markdownlint", "shape", "style", "security", "profile", "migrate"];

describe("Profile, the reserved names", () => {
	it("refuses each reserved namespace at [profile] name, with its path and its name in the message", () => {
		for (const name of ["none", "stale", ...HELD]) {
			const problems = problemsOf({ profile: { name, contract: 1 } });
			assert.strictEqual(problems.length, 1, `${name}: ${problems.join(" | ")}`);
			assert.isTrue(problems[0]?.startsWith("profile.name:"), problems[0]);
			assert.include(problems[0], `"${name}"`);
		}
	});

	it("reserves every bare core [lint] key, derived from the table so a later key is held with no edit here", () => {
		const bare = Object.keys(LintTable.fields).filter((key) => !key.includes("_"));
		assert.include(bare, "stale");
		for (const name of bare) {
			assert.isTrue(Result.isFailure(Profile.decodeManifest({ profile: { name, contract: 1 } })), name);
			assert.isTrue(Profile.isReservedNamespace(name), name);
		}
	});

	it("pins the exact bare [lint] keys that reserve a namespace, so adding one is a visible act", () => {
		// A one-word lint key reserves that namespace, and a published profile using it then fails to decode whole: a compatibility cost.
		assert.deepStrictEqual(
			Object.keys(LintTable.fields).filter((key) => !key.includes("_")),
			["stale"],
		);
	});

	it("compares without regard to case, though the namespace pattern admits none", () => {
		assert.isTrue(Profile.isReservedNamespace("Markdown"));
		assert.isTrue(Profile.isReservedNamespace("STYLE"));
		assert.isFalse(Profile.isReservedNamespace("markdowns"));
	});

	it.effect("admits a namespace that only contains a reserved name", () =>
		Effect.gen(function* () {
			for (const name of ["markdowns", "mystyle", "shape-up", "okfit-extra", "not-core", "profiles", "security2"]) {
				assert.strictEqual(
					(yield* decode({ profile: { name, contract: 1 } })).profile.name,
					name,
					`${name} is an ordinary namespace`,
				);
			}
		}),
	);

	it("is never a profile code: markdown/x, style/avoid and none/x are not namespaced names", () => {
		for (const code of ["markdown/x", "style/avoid", "security/leak", "profile/x", "migrate/x", "none/x", "stale/x"]) {
			assert.isFalse(Profile.isNamespacedName(code), code);
			assert.isFalse(Profile.isProfileCode(code), code);
			assert.isFalse(Schema.is(DiagnosticCode)(code), code);
		}
		assert.isTrue(Profile.isProfileCode("markdowns/x"));
		assert.isTrue(Profile.isProfileCode("mystyle/x"));
	});

	it.effect("refuses default as a code and as a check name, in every namespace", () =>
		Effect.gen(function* () {
			for (const namespace of ["recipes", "tiny", "markdowns"]) {
				const asCode = problemsOf({
					profile: { name: namespace, contract: 1 },
					codes: { default: { description: "x", default: "warn" } },
				});
				assert.isTrue(
					asCode.some((line) => line.startsWith("codes.default:") && line.includes("default")),
					`${namespace} code: ${asCode.join(" | ")}`,
				);
				const asCheck = problemsOf({
					profile: { name: namespace, contract: 1 },
					checks: { default: { codes: ["broken-links"], scope: "document", kind: "memoized" } },
				});
				assert.isTrue(
					asCheck.some((line) => line.startsWith("checks.default:") && line.includes("default")),
					`${namespace} check: ${asCheck.join(" | ")}`,
				);
			}
			// A name that merely contains it is an ordinary local name.
			assert.isTrue(
				Result.isSuccess(
					Profile.decodeManifest({
						profile: { name: "recipes", contract: 1 },
						codes: { "default-photo": { description: "x", default: "warn" } },
					}),
				),
			);
		}),
	);

	it("is not a namespaced name either when its local part is default", () => {
		assert.isFalse(Profile.isNamespacedName("recipes/default"));
		assert.isTrue(Profile.isNamespacedName("recipes/default-photo"));
	});
});

describe("Profile.Header and Profile.decodeManifest", () => {
	it.effect("reads the header of a contract-2 manifest whose body this okfit cannot decode", () =>
		Effect.gen(function* () {
			const raw = { profile: { name: "future", contract: 2 }, types: "a different shape", rules: [{ x: 1 }] };
			const failed = Profile.decodeManifest(raw);
			assert.isTrue(Result.isFailure(failed));
			const header = yield* Schema.decodeUnknownEffect(Profile.Header)(raw);
			assert.strictEqual(header.profile.name, "future");
			assert.strictEqual(header.profile.contract, 2);
			assert.isFalse(Profile.supports(header.profile.contract));
		}),
	);

	it.effect("decodes the recipes example with no problem", () =>
		Effect.gen(function* () {
			const result = Profile.decodeManifest(yield* manifest());
			assert.isTrue(Result.isSuccess(result));
		}),
	);

	it.effect("reports one problem per unknown key, each with its path", () =>
		Effect.gen(function* () {
			const raw = yield* manifest((value) => {
				Object.assign(value, { type: { Recipe: { description: "x" } }, tag: { x: { description: "y" } } });
				value.codes["missing-photo"]!.legacey = true;
			});
			const problems = problemsOf(raw);
			for (const path of ["type:", "tag:", "codes.missing-photo.legacey:"]) {
				assert.isTrue(
					problems.some((line) => line.startsWith(path)),
					`${path} in ${problems.join(" | ")}`,
				);
			}
			assert.strictEqual(problems.length, 3, problems.join(" | "));
		}),
	);

	it.effect("reports a [lint.<name>] table that is not the profile's, through unknownLintKeys", () =>
		Effect.gen(function* () {
			const typo = yield* manifest((value) => {
				Object.assign(value, { lint: { recpes: { missing_photo: "off" } } });
			});
			const problems = problemsOf(typo);
			assert.strictEqual(problems.length, 1, problems.join(" | "));
			assert.isTrue(problems[0]!.startsWith("lint.recpes:"));
			const inside = yield* manifest((value) => {
				Object.assign(value, { lint: { recipes: { missing_foto: "off" } } });
			});
			assert.isTrue(problemsOf(inside)[0]!.startsWith("lint.recipes.missing_foto:"));
			const own = yield* manifest((value) => {
				Object.assign(value, { lint: { recipes: { missing_photo: "off" }, status_missing: "warn" } });
			});
			assert.deepStrictEqual(problemsOf(own), []);
		}),
	);

	it.effect("refuses a stray scalar under [lint], so none survives into a merged config as a table", () =>
		Effect.gen(function* () {
			const stray = yield* manifest((value) => {
				Object.assign(value, { lint: { recipes: { missing_photo: "off" }, brokn_links: "off", other: 5 } });
			});
			const problems = problemsOf(stray);
			assert.isTrue(
				problems.some((line) => line.startsWith("lint.brokn_links:")),
				problems.join(" | "),
			);
			assert.isTrue(
				problems.some((line) => line.startsWith("lint.other:")),
				problems.join(" | "),
			);
			// the manifest schema alone is as strict, not only decodeManifest
			const alone = yield* Effect.flip(decode(stray));
			assert.strictEqual(alone._tag, "SchemaError");
			// a table with a value that is no level fails too
			const badLevel = yield* manifest((value) => {
				Object.assign(value, { lint: { recipes: { missing_photo: "bogus" } } });
			});
			assert.isTrue(problemsOf(badLevel).some((line) => line.startsWith("lint.recipes.missing_photo:")));
		}),
	);

	it.effect("reports a schema failure with its path as well", () =>
		Effect.gen(function* () {
			const raw = yield* manifest((value) => {
				value.checks.photos!.scope = "galaxy";
			});
			const problems = problemsOf(raw);
			assert.isTrue(problems.some((line) => line.startsWith("checks.photos.scope:")));
		}),
	);
});

describe("Profile.Manifest, codes and checks", () => {
	it.effect("refuses a check that declares a conformance code", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.checks.photos!.codes = ["missing-photo", "frontmatter-unclosed"];
					}),
				),
			);
			assert.include(error.message, "frontmatter-unclosed");
		}),
	);

	it.effect("refuses a non-legacy code that spells a conformance code, as it does a lint code", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.codes["frontmatter-unclosed"] = { description: "x", default: "warn" };
					}),
				),
			);
			assert.include(error.message, "frontmatter-unclosed");
		}),
	);

	it.effect("refuses an opaque check that declares requires", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				decode(
					yield* manifest((value) => {
						value.checks.photos!.kind = "opaque";
					}),
				),
			);
			assert.include(error.message, "opaque");
			assert.include(error.message, "requires");
		}),
	);

	it.effect("refuses a code or check named after an Object.prototype member, __proto__ included", () =>
		Effect.gen(function* () {
			for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
				const asCode = yield* manifest((value) => {
					Object.defineProperty(value.codes, name, {
						value: { description: "x", default: "warn" },
						enumerable: true,
						configurable: true,
						writable: true,
					});
				});
				assert.strictEqual((yield* Effect.flip(decode(asCode)))._tag, "SchemaError", `code ${name}`);
				const asCheck = yield* manifest((value) => {
					Object.defineProperty(value.checks, name, {
						value: { codes: ["missing-photo"], scope: "document", kind: "memoized" },
						enumerable: true,
						configurable: true,
						writable: true,
					});
				});
				assert.strictEqual((yield* Effect.flip(decode(asCheck)))._tag, "SchemaError", `check ${name}`);
			}
		}),
	);

	it.effect("requires a legacy declaration's default to agree with the table", () =>
		Effect.gen(function* () {
			const legacy = (code: string, level: string) => ({
				profile: { name: "software-project", contract: 1 },
				codes: { [code]: { description: "x", default: level, legacy: true } },
			});
			for (const [code, level] of [
				["project-missing", "warn"],
				["project-multiple", "off"],
				["publication-drift", "error"],
				["publication-orphan", "warn"],
			] as const) {
				const error = yield* Effect.flip(decode(legacy(code, level)));
				assert.include(error.message, code);
				assert.include(error.message, "default");
			}
			for (const [code, level] of [
				["project-missing", "error"],
				["project-not-at-root", "error"],
				["publication-drift", "warn"],
				["publication-orphan", "error"],
			] as const) {
				assert.strictEqual((yield* decode(legacy(code, level))).codes?.[code]?.default, level);
			}
		}),
	);

	it("resolveCodes never reads an inherited member as a declaration", () => {
		const unvalidated = { profile: { name: "recipes", contract: 1 }, codes: {} } as unknown as Parameters<
			typeof Profile.resolveCodes
		>[0];
		assert.deepStrictEqual(Profile.resolveCodes(unvalidated, ["constructor", "toString"]), ["constructor", "toString"]);
	});
});

describe("Profile, the contract object", () => {
	it("is frozen: assigning a member throws in strict mode", () => {
		assert.isTrue(Object.isFrozen(Profile));
		const mutable = Profile as unknown as Record<string, unknown>;
		assert.throws(() => {
			mutable.supports = () => true;
		}, TypeError);
		assert.throws(() => {
			mutable.extra = 1;
		}, TypeError);
		assert.isFalse(Profile.supports(2));
	});

	it("hands a profile the Path and Digest services a memoized check may require", () => {
		const api: ProfileApi = {
			contract: 1,
			Check,
			Facts,
			Diagnostic,
			DiagnosticRange,
			Effect,
			Path: Path.Path,
			Digest: Digest.Digest,
		};
		const check = api.Check.make({
			id: "recipes/photos",
			codes: ["recipes/missing-photo"],
			source: "profile",
			scope: "document",
			status: "implemented",
			kind: "memoized",
			reads: { document: api.Facts.Document },
			run: () =>
				api.Effect.gen(function* () {
					yield* api.Path;
					yield* api.Digest;
					return [];
				}),
		});
		assert.strictEqual(check.id, "recipes/photos");
	});
});
