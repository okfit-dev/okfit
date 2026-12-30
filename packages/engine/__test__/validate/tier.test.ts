import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer, Option } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { run } from "../../src/validate/run.js";
import { runSet } from "../../src/validate/runSet.js";
import { git } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt } from "../utils/set.js";

// R7: `run` and `runSet` take a tier in place of the two skip flags. The `edit` tier is what `skipProvenance: true` was:
// no git command at all, no untracked-resource finding and no tracked-local finding. A disabled check is covered by
// run-untracked.test.ts (`untracked`) and localTracked.test.ts (`config-local-tracked`).

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layerTest({})).pipe(
	Layer.provideMerge(TestPlatform),
);
/** `Git` and `GitHistory` that die on any call: a run that reaches git fails on it. */
const dyingGit = Layer.mergeAll(Git.layerTest({}), GitHistory.layerTest({}));
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, { extensions: {}, lint: { generated_at_drift: "off" } });
const codes = (lint: ReadonlyArray<{ readonly code: string }>) => lint.map((d) => d.code).sort();

const withRepo = <A, E, R>(body: (repo: string) => Effect.Effect<A, E, R>) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const repo = await realpath(await mkdtemp(join(tmpdir(), "okfit-run-tier-")));
			git(repo, ["init", "-q"]);
			await mkdir(join(repo, "okf"), { recursive: true });
			await writeFile(join(repo, ".gitignore"), "secret.md\n");
			await writeFile(join(repo, "secret.md"), "x\n");
			await writeFile(join(repo, "new.md"), "x\n");
			await writeFile(
				join(repo, "okf", "thing.md"),
				"---\ntype: Module\nsources:\n  - resource: ../secret.md\n  - resource: ../new.md\n---\n\n# Thing\n\nBody text.\n",
			);
			await writeFile(join(repo, "okf", "index.md"), "# Index\n\n- [Thing](thing.md)\n");
			await writeFile(join(repo, "okfit.toml"), '[bundle]\npath = "okf"\n');
			await writeFile(join(repo, "okfit.local.toml"), "[lint]\n");
			git(repo, ["add", ".gitignore", "okf", "okfit.toml", "okfit.local.toml"]);
			git(repo, ["commit", "-qm", "init"]);
			return repo;
		}),
		body,
		(repo) => Effect.promise(() => rm(repo, { recursive: true, force: true })),
	);

describe("run and runSet by tier", () => {
	it.effect("run on the edit tier spawns no git, and the full tier reports what git knows", () =>
		withRepo((repo) =>
			Effect.gen(function* () {
				const root = join(repo, "okf");
				const options = { root, projectRoot: dirname(root), config, profile: Option.none(), now };
				const edit = yield* run({ ...options, tier: "edit" }).pipe(Effect.provide(dyingGit));
				assert.deepStrictEqual(codes(edit.report.lint), []);
				// Positive control: the same bundle on the full tier reports the two git-backed findings.
				const full = yield* run({ ...options, tier: "full" });
				assert.deepStrictEqual(codes(full.report.lint), ["resource-ignored", "resource-untracked"]);
				const byDefault = yield* run(options);
				assert.deepStrictEqual(codes(byDefault.report.lint), ["resource-ignored", "resource-untracked"]);
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("runSet on the edit tier spawns no git and drops the tracked-local finding", () =>
		withRepo((repo) =>
			Effect.gen(function* () {
				const set = yield* setAt(repo);
				const bundles = set.bundles;
				const edit = yield* runSet({ set, bundles, now, tier: "edit" }).pipe(Effect.provide(dyingGit));
				assert.deepStrictEqual(
					edit.issues.map((d) => d.code),
					[],
				);
				const full = yield* runSet({ set, bundles, now, tier: "full" });
				assert.deepStrictEqual(
					full.issues.map((d) => d.code),
					["config-local-tracked"],
				);
				const disabled = yield* runSet({
					set,
					bundles,
					now,
					tier: "full",
					disabledChecks: new Set(["untracked", "config-local-tracked"]),
				});
				assert.deepStrictEqual(
					disabled.issues.map((d) => d.code),
					[],
				);
			}),
		).pipe(Effect.provide(platform)),
	);
});
