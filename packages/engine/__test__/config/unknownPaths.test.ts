import { join, relative } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { DateTime, Effect, Layer, Option } from "effect";
import { readLocalOverlay } from "../../src/config/overlay.js";
import { resolveProjectConfigFrom } from "../../src/config/resolve.js";
import { resolveBundleSet, selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { run } from "../../src/validate/run.js";
import { runSet } from "../../src/validate/runSet.js";
import { withDir } from "../utils/git.js";
import { ResolvingPlatform, TestPlatform } from "../utils/platform.js";
import { resolvedAt, resultOf, setAt, writeTree } from "../utils/set.js";

const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));

const unknownKeyMessages = (diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>) =>
	diagnostics.filter((d) => d.code === "config-unknown-key").map((d) => d.message);

describe("a [styles] table, whichever config file holds it", () => {
	const table = '[styles.docs]\ndescription = "Ours."\n';
	it.effect("is one finding, for the config the two files make, as any other form no longer read", () =>
		Effect.gen(function* () {
			for (const [project, local, expected] of [
				["", table, 1],
				[table, "", 1],
				[table, table, 1],
				["", "", 0],
			] as const) {
				yield* withDir("okfit-unknown-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, {
							"okfit.toml": `[bundle]\npath = "okf"\n\n${project}`,
							"okfit.local.toml": `[lint]\nstale = "info"\n\n${local}`,
							"okf/index.md": "# Okf\n",
						});
						const overlay = yield* readLocalOverlay(join(dir, "okfit.toml"), join(dir, "okfit.local.toml"));
						assert.deepStrictEqual(overlay.replaced, local === "" ? undefined : { styles: true });
						const set = yield* setAt(dir);
						const { runs, issues } = yield* runSet({ set, bundles: yield* selectBundles(set, Option.none()), now });
						const said = unknownKeyMessages([
							...issues,
							...runs.flatMap((ran) =>
								Option.match(ran.result, { onNone: () => [], onSome: ({ report }) => report.lint }),
							),
						]).filter((message) => message.includes("[styles] is not read"));
						assert.lengthOf(said, expected);
					}),
				).pipe(Effect.provide(platform));
			}
		}),
	);
});

describe("a misspelt [lint] key, whichever config file holds it", () => {
	it.effect("the local file's own typo is in the overlay it contributes", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[lint]\nzeta_typo = "off"\n',
					"okfit.local.toml": '[lint]\nalpha_typo = "off"\n',
				});
				const overlay = yield* readLocalOverlay(join(dir, "okfit.toml"), join(dir, "okfit.local.toml"));
				assert.deepStrictEqual(overlay.unknownPaths, { "lint.alpha_typo": true });
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a local file with no unknown top-level key still contributes an empty extensions table", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": "mystery = 1\n", "okfit.local.toml": '[lint]\nstale = "info"\n' });
				const overlay = yield* readLocalOverlay(join(dir, "okfit.toml"), join(dir, "okfit.local.toml"));
				assert.deepStrictEqual(overlay, { extensions: {}, lint: { stale: "info" } });
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a top-level unknownPaths key in the local file does not take over the project file's record", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[lint]\nzeta_typo = "off"\n',
					"okfit.local.toml": 'unknownPaths = ["x"]\n',
				});
				const overlay = yield* readLocalOverlay(join(dir, "okfit.toml"), join(dir, "okfit.local.toml"));
				assert.isUndefined(overlay.unknownPaths);
				assert.deepStrictEqual({ ...overlay.extensions }, { unknownPaths: ["x"] });
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("a typo in the project file and a different one in the local file are each reported once, sorted", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n\n[lint]\nzeta_typo = "off"\nstale = "info"\n',
					"okfit.local.toml": '[lint]\nalpha_typo = "off"\n',
					"okf/index.md": "# Okf\n",
				});
				const resolved = yield* resolvedAt(dir);
				assert.deepStrictEqual(Object.keys(resolved.config.unknownPaths ?? {}).sort(), [
					"lint.alpha_typo",
					"lint.zeta_typo",
				]);
				const result = yield* run({
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					tier: "edit",
				}).pipe(Effect.provide(platform));
				assert.deepStrictEqual(unknownKeyMessages(result.report.lint), [
					'Unknown config key "lint.alpha_typo"',
					'Unknown config key "lint.zeta_typo"',
				]);
			}),
		),
	);

	it.effect("a [lint] key that moved into software-project's table is reported with where it lives now", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n\n[lint]\npublication_drift = "off"\npublication_orphan = "warn"\n',
					"okf/index.md": "# Okf\n",
				});
				const resolved = yield* resolvedAt(dir);
				const result = yield* run({
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					tier: "edit",
				}).pipe(Effect.provide(platform));
				assert.deepStrictEqual(unknownKeyMessages(result.report.lint), [
					'Unknown config key "lint.publication_drift": it is now publication_drift in [lint.okfit]',
					'Unknown config key "lint.publication_orphan": it is now publication_orphan in [lint.okfit]',
				]);
			}),
		),
	);

	it.effect("the same typo in both files is one path, reported once", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[lint]\nbrokn_links = "off"\n',
					"okfit.local.toml": '[lint]\nbrokn_links = "info"\n',
				});
				assert.deepStrictEqual((yield* resolvedAt(dir)).config.unknownPaths, { "lint.brokn_links": true });
			}),
		),
	);

	it.effect("a top-level key named unknownPaths is an ordinary unknown key, and a clean config has no record", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okf/index.md": "# Okf\n",
					"okfit.toml": 'unknownPaths = ["x"]\n',
					"okfit.local.toml": '[lint]\nstale = "info"\n',
				});
				const resolved = yield* resolvedAt(dir);
				assert.isUndefined(resolved.config.unknownPaths);
				assert.deepStrictEqual(Object.keys(resolved.config.extensions), ["unknownPaths"]);
				const result = yield* run({
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					tier: "edit",
				}).pipe(Effect.provide(platform));
				assert.deepStrictEqual(unknownKeyMessages(result.report.lint), ['Unknown config key "unknownPaths"']);
				// control: a config with no typo anywhere has no record, not an empty one
				yield* writeTree(dir, { "okfit.toml": '[lint]\nstale = "info"\n' });
				assert.isFalse(Object.hasOwn((yield* resolvedAt(dir)).config, "unknownPaths"));
			}),
		),
	);

	it.effect("a mounted checkout's own okfit.toml typo reaches that bundle's report, and not its neighbour's", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
					"aa/okfit.toml": '[bundle]\npath = "."\n[lint]\nbrokn_links = "off"\n',
					"aa/index.md": "# Aa\n",
					"bb/okfit.toml": '[bundle]\npath = "."\n',
					"bb/index.md": "# Bb\n",
				});
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				const runs = yield* runSet({ set, bundles, now, tier: "edit" });
				assert.deepStrictEqual(unknownKeyMessages(resultOf(runs.runs, "aa").report.lint), [
					'Unknown config key "lint.brokn_links"',
				]);
				assert.deepStrictEqual(unknownKeyMessages(resultOf(runs.runs, "bb").report.lint), []);
			}).pipe(Effect.provide(platform)),
		),
	);
});

describe("a misspelt key of a shape table, whichever config file holds it", () => {
	const shape = (key: string) => `[types.Decision.shape.sections.context]\nheading = "Context"\n${key} = false\n`;

	it.effect("one written only in the local file is in the overlay it contributes, and in the resolved config", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\n', "okfit.local.toml": shape("requried") });
				const path = "types.Decision.shape.sections.context.requried";
				const overlay = yield* readLocalOverlay(join(dir, "okfit.toml"), join(dir, "okfit.local.toml"));
				assert.deepStrictEqual(overlay.unknownPaths, { [path]: true });
				assert.deepStrictEqual((yield* resolvedAt(dir)).config.unknownPaths, { [path]: true });
			}).pipe(Effect.provide(TestPlatform)),
		),
	);

	it.effect("one in a mounted bundle's own config reaches that bundle's report once, and not its neighbour's", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
					"aa/okfit.toml": `[bundle]\npath = "."\n${shape("requried")}`,
					"aa/index.md": "# Aa\n",
					"bb/okfit.toml": `[bundle]\npath = "."\n${shape("required")}`,
					"bb/index.md": "# Bb\n",
				});
				const set = yield* setAt(dir);
				const runs = yield* runSet({ set, bundles: yield* selectBundles(set, Option.none()), now, tier: "edit" });
				assert.deepStrictEqual(unknownKeyMessages(resultOf(runs.runs, "aa").report.lint), [
					'Unknown config key "types.Decision.shape.sections.context.requried"',
				]);
				assert.deepStrictEqual(unknownKeyMessages(resultOf(runs.runs, "bb").report.lint), []);
			}).pipe(Effect.provide(platform)),
		),
	);
});

describe("a stray key of [overrides] or [markdown] written in the local file", () => {
	it.effect("is in the overlay the local file contributes, and is reported once with its real path", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n\n[overrides.gen]\nfiles = ["okf/**"]\n',
					"okfit.local.toml":
						'[markdown]\nruels = 1\n\n[overrides.gen]\nfile = ["x"]\n\n[overrides.gen.lint]\nbrokn_links = "off"\n',
					"okf/index.md": "# Okf\n",
				});
				const paths = ["markdown.ruels", "overrides.gen.file", "overrides.gen.lint.brokn_links"];
				const overlay = yield* readLocalOverlay(join(dir, "okfit.toml"), join(dir, "okfit.local.toml"));
				assert.deepStrictEqual(Object.keys(overlay.unknownPaths ?? {}).sort(), paths);
				const set = yield* setAt(dir);
				const runs = yield* runSet({ set, bundles: yield* selectBundles(set, Option.none()), now, tier: "edit" });
				const messages = runs.runs.flatMap((entry) =>
					Option.isSome(entry.result) ? unknownKeyMessages(entry.result.value.report.lint) : [],
				);
				assert.deepStrictEqual(
					[...messages].sort(),
					paths.map((path) => `Unknown config key "${path}"`),
				);
			}).pipe(Effect.provide(platform)),
		),
	);
});

describe("a lint table that sets nothing under the bundle's profile", () => {
	/** The `config-unknown-key` findings of the project at `dir`, as severity and message. */
	const reportedAt = (dir: string) =>
		Effect.gen(function* () {
			const resolved = yield* resolvedAt(dir);
			const result = yield* run({
				root: resolved.bundleRoot,
				projectRoot: resolved.projectRoot,
				config: resolved.config,
				profile: resolved.profile,
				configPath: resolved.configPath,
				now,
				tier: "edit",
			}).pipe(Effect.provide(platform));
			return result.report.lint
				.filter(({ code }) => code === "config-unknown-key")
				.map(({ severity, message }) => ({ severity, message }));
		});
	const BUNDLE = '[bundle]\npath = "okf"\n';
	const tables = (level: string) =>
		`${BUNDLE}[lint]
${level}
[lint.okfit]
bogus_key = "off"
[lint.cooking]
x = "off"
[overrides.gen]
files = ["okf/**"]
[overrides.gen.lint]
brokn_links = "off"
`;

	it.effect("is reported once each, at the level config_unknown_key sets", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				for (const [level, severity] of [
					["", "warning"],
					['config_unknown_key = "error"', "error"],
				] as const) {
					yield* writeTree(dir, { "okfit.toml": tables(level), "okf/index.md": "# Okf\n" });
					const found = yield* reportedAt(dir);
					assert.deepStrictEqual(
						found.map((entry) => entry.severity),
						[severity, severity, severity],
					);
					for (const [at, path] of [
						"overrides.gen.lint.brokn_links",
						"lint.okfit.bogus_key",
						"lint.cooking",
					].entries()) {
						assert.isTrue(found[at]?.message.startsWith(`Unknown config key "${path}"`), found[at]?.message);
					}
				}
				yield* writeTree(dir, { "okfit.toml": tables('config_unknown_key = "off"') });
				assert.deepStrictEqual(yield* reportedAt(dir), []);
			}),
		),
	);

	it.effect("is reported once when only the local file holds it", () =>
		withDir("okfit-unknown-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": BUNDLE,
					"okfit.local.toml": '[lint.cooking]\nx = "off"\n',
					"okf/index.md": "# Okf\n",
				});
				const found = yield* reportedAt(dir);
				assert.strictEqual(found.length, 1);
				assert.include(found[0]?.message, '"lint.cooking"');
			}),
		),
	);
});

describe("a config with no bundle of its own", () => {
	const shared = { "shared/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n', "shared/index.md": "# Shared\n" };
	const MOUNT = '[bundles.shared]\npath = "shared"\n';
	/** The `config-unknown-key` issues of the set at a fresh project holding `tree`: file, severity and message. */
	const issuesOf = (tree: Readonly<Record<string, string>>) =>
		withDir("okfit-ownless-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...shared, ...tree });
				return (yield* setAt(dir)).issues
					.filter((issue) => issue.code === "config-unknown-key")
					.map((issue) => [relative(dir, issue.file), issue.severity, issue.message] as const);
			}),
		);

	it.effect("names a misspelt switch, on the file that holds it", () =>
		Effect.gen(function* () {
			const found = yield* issuesOf({ "okfit.toml": `${MOUNT}[profiles]\ntrustd = true\n` });
			assert.lengthOf(found, 1);
			assert.deepStrictEqual(found[0]?.slice(0, 2), ["okfit.toml", "warning"]);
			assert.include(found[0]?.[2], '"profiles.trustd"');
		}),
	);

	it.effect("names a top-level key, a lint key and a local file's key, a key of both files once", () =>
		Effect.gen(function* () {
			const found = yield* issuesOf({
				"okfit.toml": `mystery = 1\n${MOUNT}[lint.cooking]\nx = "off"\n`,
				"okfit.local.toml": 'mystery = 2\n[lint]\nbrokn_links = "off"\n',
			});
			assert.deepStrictEqual(
				found.map(([file]) => file),
				["okfit.toml", "okfit.toml", "okfit.local.toml"],
			);
			assert.include(found[0]?.[2], '"mystery"');
			assert.include(found[1]?.[2], '"lint.cooking"');
			assert.include(found[2]?.[2], '"lint.brokn_links"');
		}),
	);

	it.effect("judges a profile's table by the profile the config names", () =>
		Effect.gen(function* () {
			const found = yield* issuesOf({
				"okfit.toml": `${MOUNT}[lint.okfit]\npublication_drift = "off"\nbogus_key = "off"\n`,
			});
			assert.lengthOf(found, 1);
			assert.include(found[0]?.[2], '"lint.okfit.bogus_key"');
		}),
	);

	it.effect("takes the severity the config sets", () =>
		Effect.gen(function* () {
			const at = (level: string) =>
				issuesOf({ "okfit.toml": `mystery = 1\n${MOUNT}[lint]\nconfig_unknown_key = "${level}"\n` });
			assert.deepStrictEqual(
				(yield* at("error")).map(([, severity]) => severity),
				["error"],
			);
			assert.deepStrictEqual(yield* at("off"), []);
		}),
	);

	it.effect("leaves a config that has a bundle to its bundle's check, so nothing is said twice", () =>
		Effect.gen(function* () {
			const tree = { "okfit.toml": `mystery = 1\n[bundle]\npath = "okf"\n${MOUNT}`, "okf/index.md": "# Okf\n" };
			assert.deepStrictEqual(yield* issuesOf(tree), []);
		}),
	);

	it.effect("a winning user-level config is judged the same way, on its own path", () =>
		withDir("okfit-ownless-", (dir) =>
			Effect.gen(function* () {
				const path = join(dir, "xdg", "okfit", "config.toml");
				const resolved = yield* resolveProjectConfigFrom(
					{ pathArg: Option.some(dir), explicitConfigPath: Option.none(), cwd: dir },
					Option.some({
						path,
						resolver: "xdg",
						value: { extensions: { mystery: 1 }, bundles: { shared: { path: "shared" } } },
					}),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				const { issues } = yield* resolveBundleSet(resolved);
				assert.deepStrictEqual(
					issues.map(({ code, file, message }) => [code, file, message]),
					[["config-unknown-key", path, 'Unknown config key "mystery"']],
				);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("runSet carries the finding in the set's issues, and in no bundle's report", () =>
		withDir("okfit-ownless-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...shared, "okfit.toml": `mystery = 1\n${MOUNT}` });
				const set = yield* setAt(dir);
				const ran = yield* runSet({ set, bundles: yield* selectBundles(set, Option.none()), now, tier: "edit" });
				assert.deepStrictEqual(unknownKeyMessages(ran.issues), ['Unknown config key "mystery"']);
				assert.deepStrictEqual(unknownKeyMessages(resultOf(ran.runs, "shared").report.lint), []);
			}).pipe(Effect.provide(platform)),
		),
	);
});
