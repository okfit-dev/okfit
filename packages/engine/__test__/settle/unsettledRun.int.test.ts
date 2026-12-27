/**
 * @module-tag int
 */

// `checkout-unsettled` through a run and a real settle: which events report it, and that it goes once the move is finished.
import { assert, describe, it, layer } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { makeEngine } from "../../src/engine/Engine.js";
import { resolveFolderSet } from "../../src/engine/run.js";
import { unsettledOf } from "../../src/settle/unsettled.js";
import { verifyTree } from "../../src/submit/verifyTree.js";
import { runSet } from "../../src/validate/runSet.js";
import { folderAt } from "../utils/folders.js";
import { realGitPlatform } from "../utils/folderValidate.js";
import { git, initRepo, withDir } from "../utils/git.js";
import { failedMove, git as gitIn } from "../utils/resolveWorld.js";
import { setAt, writeTree } from "../utils/set.js";
import { localEntry, readRecord, settleIn, switchFlakyPlatform, writeRecord } from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld } from "../utils/submitWorld.js";
import { KB, PROJECT_FILES, UNFINISHED, recordText, writeKbRecord } from "../utils/unsettled.js";

const now = DateTime.makeUnsafe("2026-10-01T00:00:00Z");
const CODE = "checkout-unsettled";
const MOVE = "an earlier update's checkout move for fix-a in kb (#7) is unfinished; run okfit bundles settle kb";
const messages = (issues: ReadonlyArray<{ readonly code: string; readonly message: string }>) =>
	issues.filter((issue) => issue.code === CODE).map((issue) => issue.message);

describe("checkout-unsettled in a run", () => {
	it.live("is a finding of the set in `runSet` on both tiers, once, unless it is disabled", () =>
		withDir("okfit-unsettled-run-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_FILES);
				yield* writeKbRecord(dir, UNFINISHED);
				const set = yield* setAt(dir);
				const issues = (over: { readonly tier?: "edit" | "full"; readonly disabledChecks?: ReadonlySet<string> }) =>
					runSet({ set, bundles: [], now, ...over }).pipe(Effect.map((run) => messages(run.issues)));
				assert.deepStrictEqual(yield* issues({ tier: "full" }), [MOVE]);
				assert.deepStrictEqual(yield* issues({ tier: "edit" }), [MOVE]);
				assert.deepStrictEqual(yield* issues({ disabledChecks: new Set([CODE]) }), []);
				assert.deepStrictEqual(messages(set.issues), [], "the set's own issues, which other commands print, hold none");
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);

	it.live("follows the record when an engine resolves the folder again, and holds the record's path", () =>
		withDir("okfit-unsettled-folder-", (dir) =>
			Effect.scoped(
				Effect.gen(function* () {
					yield* writeTree(dir, PROJECT_FILES);
					const engine = yield* makeEngine({});
					const resolve = Effect.gen(function* () {
						const { set } = yield* resolveFolderSet(engine, folderAt(dir), { now, tier: "edit" });
						const run = Option.getOrThrow(yield* engine.setRun(dir, []));
						assert.deepStrictEqual(messages(run.issues), messages(set.unsettled?.findings ?? []));
						return { found: messages(run.issues), records: set.unsettled?.records };
					});
					const records = [`${dir}/kb/.git/okfit-submit.json`];
					assert.deepStrictEqual(yield* resolve, { found: [], records });
					yield* writeKbRecord(dir, UNFINISHED);
					assert.deepStrictEqual(yield* resolve, { found: [MOVE], records });
					yield* writeKbRecord(dir, recordText([]));
					assert.deepStrictEqual(yield* resolve, { found: [], records });
				}),
			),
		).pipe(Effect.provide(realGitPlatform)),
	);

	it.live("never blocks a submit's own validation of the edited tree, whatever its severity", () =>
		withDir("okfit-unsettled-tree-", (dir) =>
			Effect.gen(function* () {
				const root = `[bundle_set]\ndiscover = ["gamma/okfit.toml"]\n\n${KB}\n[lint]\ncheckout_unsettled = "error"\n`;
				yield* writeTree(dir, {
					...PROJECT_FILES,
					"okfit.toml": root,
					"gamma/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
					"gamma/index.md": "# Index\n",
				});
				yield* writeKbRecord(dir, UNFINISHED);
				initRepo(dir);
				git(dir, ["add", "okfit.toml", "gamma"]);
				git(dir, ["commit", "-qm", "seed"]);
				assert.deepStrictEqual((yield* verifyTree(dir, ["gamma"])).blocking, []);
			}),
		).pipe(Effect.provide(realGitPlatform)),
	);
});

layer(switchFlakyPlatform)("checkout-unsettled and settle", (it) => {
	const found = (world: Effect.Success<ReturnType<typeof makeWorld>>) =>
		Effect.gen(function* () {
			return messages((yield* unsettledOf(yield* world.set)).findings);
		});

	it.effect("an update whose checkout move failed is reported until settle finishes it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			assert.deepStrictEqual(yield* found(world), []);
			yield* failedMove(world, github);
			assert.lengthOf((yield* readRecord(world)).retired, 1);
			assert.deepStrictEqual(yield* found(world), [MOVE.replace("#7", "#1")]);
			github.failedChecks.delete(1);
			yield* settleIn(world, github, "foreground");
			assert.deepStrictEqual((yield* readRecord(world)).retired, []);
			assert.deepStrictEqual(yield* found(world), [], "an open pull request is not reported");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a commit whose entry is gone is reported while the checkout holds it, and only then", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const { localCommit } = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const held = MOVE.replace(" (#7)", "");
			yield* writeRecord(world, [], [], [{ topic: "fix-a", commit: localCommit }]);
			assert.deepStrictEqual(yield* found(world), [held]);
			// One the checkout no longer holds only waits to leave the record: settle has nothing for a person there.
			yield* writeRecord(world, [], [], [{ topic: "fix-a", commit: "a".repeat(40) }]);
			assert.deepStrictEqual(yield* found(world), []);
			// Control for the refusal: the same held commit in a checkout whose git config okfit refuses to run git under.
			yield* writeRecord(world, [], [], [{ topic: "fix-a", commit: localCommit }]);
			yield* gitIn(world, ["config", "core.fsmonitor", "/nowhere/hook"]);
			const refused = yield* found(world);
			assert.lengthOf(refused, 1);
			assert.include(refused[0], "okfit cannot read what is in flight in kb");
		}),
	);
});
