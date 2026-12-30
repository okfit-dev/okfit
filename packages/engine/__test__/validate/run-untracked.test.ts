import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer, Option } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { run } from "../../src/validate/run.js";
import { givenBundle } from "../utils/engine.js";
import { git } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";

// #279 wiring: `run` raises resource-ignored / resource-untracked in a real
// repository, the `edit` tier and a disabled `untracked` check each suppress it, and the
// language server's engine (built with `untracked` disabled) never runs it. The lint itself is covered by
// untracked.test.ts; this suite proves it is actually connected.

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layerTest({})).pipe(
	Layer.provideMerge(TestPlatform),
);
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
// Drift lint off: this suite scripts no git history.
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, { extensions: {}, lint: { generated_at_drift: "off" } });

const withRepo = <A, E, R>(body: (bundleRoot: string) => Effect.Effect<A, E, R>) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const repo = await realpath(await mkdtemp(join(tmpdir(), "okfit-run-untracked-")));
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
			git(repo, ["add", ".gitignore", "okf"]);
			git(repo, ["commit", "-qm", "init"]);
			return repo;
		}),
		(repo) => body(join(repo, "okf")),
		(repo) => Effect.promise(() => rm(repo, { recursive: true, force: true })),
	);

const codes = (lint: ReadonlyArray<{ readonly code: string }>) => lint.map((d) => d.code).sort();

describe("run — untracked resource lint wiring (issue #279)", () => {
	it.effect("reports resource-ignored and resource-untracked in a real repository", () =>
		withRepo((root) =>
			Effect.gen(function* () {
				const result = yield* run({ root, projectRoot: dirname(root), config, profile: Option.none(), now });
				assert.deepStrictEqual(codes(result.report.lint), ["resource-ignored", "resource-untracked"]);
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("the edit tier suppresses it", () =>
		withRepo((root) =>
			Effect.gen(function* () {
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config,
					profile: Option.none(),
					now,
					tier: "edit",
				});
				assert.deepStrictEqual(codes(result.report.lint), []);
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("a disabled untracked check suppresses it", () =>
		withRepo((root) =>
			Effect.gen(function* () {
				const result = yield* run({
					root,
					projectRoot: dirname(root),
					config,
					profile: Option.none(),
					now,
					disabledChecks: new Set(["untracked"]),
				});
				assert.deepStrictEqual(codes(result.report.lint), []);
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("an engine built with untracked disabled does not run it, even on a full-tier step", () =>
		withRepo((root) =>
			Effect.gen(function* () {
				const step = (disabled: boolean) =>
					Effect.gen(function* () {
						const engine = yield* makeGivenEngine(disabled ? { disabledChecks: new Set(["untracked"]) } : {});
						const outcome = yield* engine.dispatch({
							changes: [givenBundle({ root, projectRoot: dirname(root), config, profile: Option.none() })],
							now,
							tier: "full",
							validate: [root],
						});
						const validated = outcome.bundles.get(root);
						assert.strictEqual(validated?._tag, "Validated");
						return validated?._tag === "Validated" ? [...validated.changed.values()].flat().map((d) => d.code) : [];
					}).pipe(Effect.scoped);
				assert.deepStrictEqual(yield* step(true), []);
				// Positive control: the same repo reports through an engine that runs it.
				assert.deepStrictEqual((yield* step(false)).sort(), ["resource-ignored", "resource-untracked"]);
			}),
		).pipe(Effect.provide(platform)),
	);
});
