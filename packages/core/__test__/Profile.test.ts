import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { Effect, Path, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { Check } from "../src/Check.js";
import { Diagnostic, DiagnosticCode, DiagnosticRange } from "../src/Diagnostic.js";
import { DiagnosticFix } from "../src/DiagnosticFix.js";
import { Facts, ProfileFacts } from "../src/Facts.js";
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

	it.effect("has no legacy flag: a code's `legacy` is an unknown key, and a bare profile code cannot be declared", () =>
		Effect.gen(function* () {
			const flagged = Profile.decodeManifest({
				profile: { name: "software-project", contract: 1 },
				codes: { "publication-drift": { description: "x", default: "warn", legacy: true } },
			});
			assert.isTrue(Result.isFailure(flagged));
			if (Result.isFailure(flagged)) {
				assert.deepStrictEqual(
					flagged.failure.map((problem) => problem.path),
					[["codes", "publication-drift", "legacy"]],
				);
			}
			// Without the flag, "publication-drift" is an ordinary local name, qualified under the profile's namespace.
			const decoded = yield* decode({
				profile: { name: "software-project", contract: 1 },
				codes: { "publication-drift": { description: "x", default: "warn" } },
			});
			assert.deepStrictEqual(Profile.resolveCodes(decoded, ["publication-drift"]), [
				"software-project/publication-drift",
			]);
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

	it.effect("refuses a code that spells a core code", () =>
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

	it("takes its type, tag, lint and override tables from OkfitConfig's own fields, so a new key in them needs no edit here", () => {
		assert.strictEqual(Profile.Manifest.fields.types, okfitConfigFields.fields.types);
		assert.strictEqual(Profile.Manifest.fields.tags, okfitConfigFields.fields.tags);
		assert.strictEqual(Profile.Manifest.fields.lint, okfitConfigFields.fields.lint);
		// A profile sets the rules and never which files a project lints.
		assert.deepStrictEqual(Object.keys(Profile.Manifest.fields.markdown.schema.fields), ["rules"]);
		assert.strictEqual(
			Profile.Manifest.fields.markdown.schema.fields.rules,
			okfitConfigFields.fields.markdown.schema.fields.rules,
		);
		assert.strictEqual(Profile.Manifest.fields.overrides, okfitConfigFields.fields.overrides);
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
	it("keeps no table of bare profile codes: every profile code is namespaced", () => {
		assert.isUndefined((Profile as unknown as Record<string, unknown>).LEGACY_CODES);
		assert.isUndefined((Profile as unknown as Record<string, unknown>).isLegacyCode);
		for (const bare of [
			"publication-drift",
			"publication-orphan",
			"project-missing",
			"project-multiple",
			"project-not-at-root",
		]) {
			assert.isFalse(Profile.isProfileCode(bare), bare);
		}
	});

	it("tells a profile code from anything else", () => {
		assert.isTrue(Profile.isProfileCode("recipes/missing-photo"));
		assert.isTrue(Profile.isProfileCode("software-project/project-missing"));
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

	it.effect("resolves a check's codes: declared are qualified and core stay bare", () =>
		Effect.gen(function* () {
			const decoded = yield* decode({
				profile: { name: "software-project", contract: 1 },
				codes: {
					"project-missing": { description: "x", default: "error" },
					"missing-photo": { description: "x", default: "warn" },
				},
				checks: {
					project: { codes: ["project-missing", "missing-photo", "broken-links"], scope: "bundle", kind: "memoized" },
				},
			});
			assert.deepStrictEqual(Profile.resolveCodes(decoded, decoded.checks?.project?.codes ?? []), [
				"software-project/project-missing",
				"software-project/missing-photo",
				"broken-links",
			]);
		}),
	);

	it("names a place inside a bundle, and refuses every other path", () => {
		for (const ok of ["a.md", "notes/deep/a.md", "caf\u00e9.md", "with space.md"]) {
			assert.isUndefined(Profile.bundlePathProblem(ok), ok);
		}
		const hidden = [0x1b, 0x202e, 0x200b, 0].map((code) => `a${String.fromCodePoint(code)}.md`);
		for (const bad of ["", "/etc/x", "../x", "a/../x", "a//b", "a/", "./a", "a\\b", "C:\\x", "a\nb.md", ...hidden]) {
			assert.isString(Profile.bundlePathProblem(bad), JSON.stringify(bad));
		}
	});

	it("names the report source by code", () => {
		assert.strictEqual(Profile.reportSource("broken-links"), "core.lint");
		assert.strictEqual(Profile.reportSource("frontmatter-unclosed"), "core.conformance");
		assert.strictEqual(Profile.reportSource("software-project/publication-drift"), "profile");
		assert.strictEqual(Profile.reportSource("software-project/project-missing"), "profile");
		assert.strictEqual(Profile.reportSource("recipes/missing-photo"), "profile");
		assert.strictEqual(Profile.reportSource("markdown/line-length"), "markdown");
	});

	it.effect("Diagnostic.code admits a profile code and nothing else new", () =>
		Effect.gen(function* () {
			const decodeCode = Schema.decodeUnknownEffect(DiagnosticCode);
			assert.strictEqual(yield* decodeCode("recipes/missing-photo"), "recipes/missing-photo");
			assert.strictEqual(yield* decodeCode("software-project/project-multiple"), "software-project/project-multiple");
			for (const bad of [
				"not-a-code",
				"Recipes/x",
				"recipes/",
				"/x",
				"a/b/c",
				"publication-drift",
				"project-missing",
			]) {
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
		for (const code of ["style/avoid", "security/leak", "profile/x", "migrate/x", "none/x", "stale/x"]) {
			assert.isFalse(Profile.isNamespacedName(code), code);
			assert.isFalse(Profile.isProfileCode(code), code);
			assert.isFalse(Schema.is(DiagnosticCode)(code), code);
		}
		// A core family's code is a diagnostic code, and still never a profile's.
		assert.isFalse(Profile.isNamespacedName("markdown/x"));
		assert.isFalse(Profile.isProfileCode("markdown/x"));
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

	it("takes [lint.markdown] default in [lint] and in an override, and judges an override's tables as [lint]'s", () => {
		const profile = { name: "recipes", contract: 1 };
		const family = { markdown: { default: "warn" } };
		assert.deepStrictEqual(problemsOf({ profile, lint: family }), []);
		assert.deepStrictEqual(problemsOf({ profile, overrides: { a: { files: ["okf/**"], lint: family } } }), []);
		const typo = problemsOf({
			profile,
			overrides: { a: { files: ["okf/**"], lint: { recpes: { missing_photo: "off" } } } },
		});
		assert.strictEqual(typo.length, 1, typo.join(" | "));
		assert.isTrue(typo[0]?.startsWith("overrides.a.lint.recpes:"), typo[0]);
	});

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

	it("refuses a check that declares a core-owned family's code", () => {
		const problems = problemsOf({
			profile: { name: "recipes", contract: 1 },
			checks: { lines: { codes: ["markdown/line-length"], scope: "document", kind: "memoized" } },
		});
		assert.isTrue(
			problems.some((line) => line.startsWith("checks.lines.codes.0:")),
			problems.join(" | "),
		);
	});

	it.effect("refuses a code that spells a conformance code, as it does a lint code", () =>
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

	it("resolveCodes never reads an inherited member as a declaration", () => {
		const unvalidated = { profile: { name: "recipes", contract: 1 }, codes: {} } as unknown as Parameters<
			typeof Profile.resolveCodes
		>[0];
		assert.deepStrictEqual(Profile.resolveCodes(unvalidated, ["constructor", "toString"]), ["constructor", "toString"]);
	});
});

/** What a profile's code may read (#736): frozen. A new key of `Facts` stays out until the contract says otherwise. */
const EXPOSED = [
	"Actors",
	"Bundle",
	"ConfigFile",
	"DeclaredVersion",
	"Document",
	"Layout",
	"LinkTargets",
	"NonConcepts",
	"Now",
	"ReferencedConcepts",
	"Scaffolds",
	"SupersededByTarget",
	"Tags",
	"TypeRules",
	"Walk",
];

describe("Profile, the contract object", () => {
	it("exposes exactly fifteen facts to a profile, each the handle core's own checks read", () => {
		assert.deepStrictEqual(
			Object.keys(ProfileFacts).sort(),
			EXPOSED,
			"the facts a profile reads are frozen (okf/decisions/profile-contract.md): keep a fact core adds for its own checks out of ProfileFacts",
		);
		assert.isTrue(Object.isFrozen(ProfileFacts));
		for (const [name, key] of Object.entries(ProfileFacts)) {
			assert.strictEqual<unknown>(key, Facts[name as keyof typeof Facts], name);
		}
		// Control: core has facts of its own that a profile is not given.
		assert.includeMembers(Object.keys(Facts), [
			"Markdown",
			"Outline",
			"OutlineShape",
			"OverrideSelectors",
			"Shapes",
			"UnknownLintKeys",
		]);
	});

	it("leaves core's own facts out of the type of the api", () => {
		const api = { Facts: ProfileFacts } as unknown as ProfileApi;
		// @ts-expect-error the outline is not part of the profile contract
		assert.isUndefined(api.Facts.Outline);
		// @ts-expect-error nor are the resolved shapes
		assert.isUndefined(api.Facts.Shapes);
		// @ts-expect-error nor is the text and parse of a file that is no concept
		assert.isUndefined(api.Facts.Markdown);
	});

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
			Facts: ProfileFacts,
			Diagnostic,
			DiagnosticRange,
			DiagnosticFix,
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

describe("Profile.Manifest, what init writes is decided at decode", () => {
	const RLO = "a\u202Eb";
	/** The hostile spellings of a path: traversal, absolute, a drive, a backslash, a hidden character, a newline. */
	const HOSTILE_PATHS: ReadonlyArray<readonly [string, string]> = [
		["traversal", "../../etc"],
		["traversal inside", "a/../b"],
		["dot segment", "a/./b"],
		["absolute", "/abs"],
		["drive", "C:\\x"],
		["backslash", "a\\b"],
		["empty segment", "a//b"],
		["right-to-left override", RLO],
		["newline", "a\nb"],
		["empty", ""],
	];
	const preset = (surface: Record<string, unknown>) => ({
		name: "p",
		description: "A preset.",
		additive: false,
		surfaces: [{ file: "surfaces/readme.md", frontmatter: { type: "Surface" }, body: "# readme\n", ...surface }],
	});
	const withLayout = (directory: string) => ({
		profile: { name: "tiny", contract: 1 },
		layout: { directories: [{ directory, type: "Recipe" }] },
	});
	const withPreset = (surface: Record<string, unknown>) => ({
		profile: { name: "tiny", contract: 1 },
		docs_presets: [preset(surface)],
	});

	it("accepts the ordinary spellings (control)", () => {
		assert.deepStrictEqual(problemsOf(withLayout("recipes")), []);
		assert.deepStrictEqual(problemsOf(withLayout("docs/recipes")), []);
		assert.deepStrictEqual(problemsOf(withPreset({})), []);
		assert.deepStrictEqual(problemsOf(withPreset({ body: "# a\n\n\tindented\r\nline\n" })), []);
	});

	for (const [label, directory] of HOSTILE_PATHS) {
		it(`refuses a layout directory that is ${label}`, () => {
			const problems = problemsOf(withLayout(directory));
			assert.isTrue(
				problems.some((line) => line.startsWith("layout.directories.0.directory:")),
				problems.join(" | "),
			);
		});
		it(`refuses a docs preset file that is ${label}`, () => {
			const problems = problemsOf(withPreset({ file: directory }));
			assert.isTrue(
				problems.some((line) => line.startsWith("docs_presets.0.surfaces.0.file:")),
				problems.join(" | "),
			);
		});
	}

	it("refuses a hidden character or a control character in a body, but not layout whitespace", () => {
		for (const body of [`# a ${RLO}`, "# a\u0000", "# a\u200B", "# a\r"]) {
			const problems = problemsOf(withPreset({ body }));
			assert.isTrue(
				problems.some((line) => line.startsWith("docs_presets.0.surfaces.0.body:")),
				JSON.stringify(body),
			);
		}
	});

	it("refuses a hidden or control character in a frontmatter key or value, naming the key", () => {
		for (const frontmatter of [
			{ type: "Surface", title: `a ${RLO}` },
			{ type: "Surface", title: "a\nb" },
			{ [`x-${RLO}`]: "v" },
			{ "x\nkey": "v" },
		]) {
			const problems = problemsOf(withPreset({ frontmatter }));
			assert.isTrue(
				problems.some((line) => line.startsWith("docs_presets.0.surfaces.0.frontmatter")),
				JSON.stringify(frontmatter),
			);
		}
	});

	it("never echoes the hostile text: the message shows it with markers", () => {
		const [line] = problemsOf(withLayout(RLO));
		assert.isFalse(line?.includes("\u202E") ?? true, line);
		assert.isTrue(line?.includes("U+202E") ?? false, line);
	});
});
