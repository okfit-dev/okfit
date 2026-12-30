import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { DateTime, Effect, Layer, Option } from "effect";
import { localTrackedFindings } from "../../src/config/localTracked.js";
import { selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { runSet } from "../../src/validate/runSet.js";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt, writeTree } from "../utils/set.js";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const DATE = "2026-09-01T00:00:00+00:00";

const project = (lint = "") => ({
	"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n${lint}`,
	"okf/index.md": "# Index\n",
});
const LOCAL = {
	"okfit.local.toml": '[bundles.pv]\npath = "pv"\n',
	"pv/index.md": "# Index\n",
	"pv/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
};

/** A repository whose first commit holds `committed`, then the local file written beside it. */
const seeded = (dir: string, committed: Record<string, string>) =>
	Effect.gen(function* () {
		yield* writeTree(dir, committed);
		initRepo(dir);
		commit(dir, "seed", DATE);
		yield* writeTree(dir, LOCAL);
	});

const found = (dir: string) =>
	Effect.gen(function* () {
		return yield* localTrackedFindings(yield* setAt(dir));
	}).pipe(Effect.provide(platform));

describe("localTrackedFindings", () => {
	it.effect("flags a local file git tracks, once, as a warning of the set itself", () =>
		withDir("okfit-lt-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir, project());
				// control: the file is on disk but not in the index
				assert.deepStrictEqual(yield* found(dir), []);
				git(dir, ["add", "okfit.local.toml"]);
				const findings = yield* found(dir);
				assert.deepStrictEqual(
					findings.map((d) => [d.code, d.severity, d.file]),
					[["config-local-tracked", "warning", "okfit.local.toml"]],
				);
			}),
		),
	);

	it.effect("takes its severity from the own bundle's lint table, and off omits it", () =>
		withDir("okfit-lt-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir, project('\n[lint]\nconfig_local_tracked = "error"\n'));
				git(dir, ["add", "okfit.local.toml"]);
				assert.deepStrictEqual(
					(yield* found(dir)).map((d) => d.severity),
					["error"],
				);
			}),
		),
	);

	it.effect("off omits the finding", () =>
		withDir("okfit-lt-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir, project('\n[lint]\nconfig_local_tracked = "off"\n'));
				git(dir, ["add", "okfit.local.toml"]);
				assert.deepStrictEqual(yield* found(dir), []);
			}),
		),
	);

	it.effect("a knowledge repository with no [bundle] of its own takes the severity from its own [lint]", () =>
		withDir("okfit-lt-", (dir) =>
			Effect.gen(function* () {
				const keeper = (level: string) => ({
					"okfit.toml": `[bundles.okf]\npath = "okf"\n[lint]\nconfig_local_tracked = "${level}"\n`,
					"okf/index.md": "# Index\n",
				});
				yield* seeded(dir, keeper("error"));
				git(dir, ["add", "okfit.local.toml"]);
				assert.deepStrictEqual(
					(yield* found(dir)).map((d) => d.severity),
					["error"],
				);
				yield* writeTree(dir, keeper("warn"));
				assert.deepStrictEqual(
					(yield* found(dir)).map((d) => d.severity),
					["warning"],
				);
				yield* writeTree(dir, keeper("off"));
				assert.deepStrictEqual(yield* found(dir), []);
			}),
		),
	);

	it.effect("outside a repository nothing can be asked, so there is no finding", () =>
		withDir("okfit-lt-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...project(), ...LOCAL });
				assert.deepStrictEqual(yield* found(dir), []);
			}),
		),
	);

	it.effect("runSet adds it to the set's issues, and the edit tier or a disabled check turns it off", () =>
		withDir("okfit-lt-", (dir) =>
			Effect.gen(function* () {
				yield* seeded(dir, project());
				git(dir, ["add", "okfit.local.toml"]);
				const issuesWith = (options: { tier?: "edit" | "full"; disabledChecks?: ReadonlySet<string> }) =>
					Effect.gen(function* () {
						const set = yield* setAt(dir);
						const bundles = yield* selectBundles(set, Option.none());
						return (yield* runSet({ set, bundles, now, ...options })).issues.map((d) => d.code);
					}).pipe(Effect.provide(platform));
				assert.deepStrictEqual(yield* issuesWith({ tier: "full" }), ["config-local-tracked"]);
				assert.deepStrictEqual(yield* issuesWith({}), ["config-local-tracked"]);
				assert.deepStrictEqual(yield* issuesWith({ tier: "edit" }), []);
				assert.deepStrictEqual(yield* issuesWith({ disabledChecks: new Set(["config-local-tracked"]) }), []);
				// Disabling another check leaves it on.
				assert.deepStrictEqual(yield* issuesWith({ disabledChecks: new Set(["untracked"]) }), ["config-local-tracked"]);
			}),
		),
	);
});
