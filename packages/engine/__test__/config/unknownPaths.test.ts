import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { GitHistory } from "@okfit/profiles";
import { DateTime, Effect, Layer, Option } from "effect";
import { readLocalOverlay } from "../../src/config/overlay.js";
import { selectBundles } from "../../src/config/set.js";
import { run } from "../../src/validate/run.js";
import { runSet } from "../../src/validate/runSet.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { resolvedAt, resultOf, setAt, writeTree } from "../utils/set.js";

const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));

const unknownKeyMessages = (diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>) =>
	diagnostics.filter((d) => d.code === "config-unknown-key").map((d) => d.message);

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
					'Unknown config key "lint.publication_drift": it is now publication_drift in [lint.software-project]',
					'Unknown config key "lint.publication_orphan": it is now publication_orphan in [lint.software-project]',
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
[lint.software-project]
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
						"lint.software-project.bogus_key",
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
