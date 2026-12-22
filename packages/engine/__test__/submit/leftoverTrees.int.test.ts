/**
 * @module-tag int
 */

// A run killed during a replay leaves a worktree and an `okfit-submit/<topic>` branch in the checkout. The next run
// that holds the lock clears what is provably okfit's own, and never a branch or a commit of the user's.
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { SubmitOutcome } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import { clearReplayLeftovers } from "../../src/submit/leftoverTrees.js";
import { commitIn, plantLeftover } from "../utils/settleFollowups.js";
import type { SettleWorld } from "../utils/settleWorld.js";
import {
	fetchMain,
	leftovers,
	okfitMessage,
	onlyOutcome,
	pullOf,
	recordedEntry,
	settleIn,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

const only = (outcomes: ReadonlyArray<SubmitOutcome>): SubmitOutcome => {
	assert.strictEqual(outcomes.length, 1, JSON.stringify(outcomes));
	return outcomes[0] as SubmitOutcome;
};

const submitFixA = (world: SettleWorld) =>
	Effect.gen(function* () {
		yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
		return only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
	});

const cleared = (world: SettleWorld) =>
	Effect.gen(function* () {
		const { extraWorktrees, refs } = yield* leftovers(world);
		assert.deepStrictEqual({ extraWorktrees, refs }, { extraWorktrees: 0, refs: "" });
	});

/** The replay branch's commit, `""` when the branch is gone. */
const tipOf = (world: SettleWorld) =>
	GitFixture.git(world.checkout, ["for-each-ref", "--format=%(objectname)", "refs/heads/okfit-submit/fix-a"]);

/** okfit's leftover commit as a merge commit or a fast-forward leaves it: the followed branch holds it. Its worktree. */
const plantMerged = (world: SettleWorld) =>
	Effect.gen(function* () {
		const tree = yield* plantLeftover(world, "fix-a");
		yield* commitIn(tree, okfitMessage("fix-a"));
		yield* GitFixture.git(tree, ["push", "-q", world.remote.path, "HEAD:refs/heads/main"]);
		yield* fetchMain(world);
		return tree;
	});

type Plant = (world: SettleWorld) => Effect.Effect<void, unknown, ChildProcessSpawner.ChildProcessSpawner>;

// Each kills a run at another point; every one of them must let the next submit through.
const KILLED: ReadonlyArray<readonly [string, Plant]> = [
	["before its branch was made", (world) => Effect.asVoid(plantLeftover(world, "fix-a", { detached: true }))],
	["before its commit", (world) => Effect.asVoid(plantLeftover(world, "fix-a"))],
	[
		"after its commit",
		(world) => Effect.flatMap(plantLeftover(world, "fix-a"), (tree) => commitIn(tree, okfitMessage("fix-a"))),
	],
	[
		"with its temporary directory gone since",
		(world) =>
			Effect.map(plantLeftover(world, "fix-a"), (tree) => rmSync(dirname(tree), { recursive: true, force: true })),
	],
	[
		"after its commit, with its temporary directory gone since",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a");
				yield* commitIn(tree, okfitMessage("fix-a"));
				rmSync(dirname(tree), { recursive: true, force: true });
			}),
	],
	[
		"between removing the worktree and the branch",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a");
				yield* commitIn(tree, okfitMessage("fix-a"));
				yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", tree]);
			}),
	],
	["after its commit, which the followed branch holds by now", (world) => Effect.asVoid(plantMerged(world))],
];

// Not okfit's: each stays, and the submit answers as before.
const FOREIGN: typeof KILLED = [
	[
		"a person's worktree on that branch",
		(world) => Effect.asVoid(plantLeftover(world, "fix-a", { tree: join(world.dir, "mine") })),
	],
	[
		"a person's commit",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a", { tree: join(world.dir, "mine") });
				yield* commitIn(tree, "my work");
				yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", tree]);
			}),
	],
	[
		"okfit's commit with a person's on top",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a", { tree: join(world.dir, "mine") });
				yield* commitIn(tree, okfitMessage("fix-a"));
				yield* commitIn(tree, okfitMessage("fix-a"), "beta/more.md");
				yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", tree]);
			}),
	],
	[
		"a person's commit in okfit's own leftover worktree",
		(world) => Effect.flatMap(plantLeftover(world, "fix-a"), (tree) => commitIn(tree, "my work")),
	],
	[
		"okfit's commit a person amended",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a");
				yield* commitIn(tree, okfitMessage("fix-a"));
				writeFileSync(join(tree, "beta/mine.md"), NOTE("\n\nMine."));
				yield* GitFixture.git(tree, ["add", "-A"]);
				// An amend keeps the author time; the explicit one stands for a commit made earlier than this second.
				const date = "2026-01-01T00:00:00Z";
				yield* GitFixture.git(tree, ["commit", "-q", "--amend", "--no-edit", "--date", date]);
			}),
	],
	// okfit leaves the worktree of its own commit clean, so whatever is not committed there is a person's.
	[
		"an untracked file beside okfit's commit",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a");
				yield* commitIn(tree, okfitMessage("fix-a"));
				writeFileSync(join(tree, "beta/mine.md"), NOTE("\n\nMine."));
			}),
	],
	[
		"an uncommitted edit over okfit's commit",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a");
				yield* commitIn(tree, okfitMessage("fix-a"));
				writeFileSync(join(tree, "beta/left.md"), NOTE("\n\nMine."));
			}),
	],
	[
		"an untracked file beside okfit's commit, which the followed branch holds by now",
		(world) => Effect.map(plantMerged(world), (tree) => writeFileSync(join(tree, "beta/mine.md"), NOTE("\n\nMine."))),
	],
	[
		"an uncommitted edit over okfit's commit, which the followed branch holds by now",
		(world) => Effect.map(plantMerged(world), (tree) => writeFileSync(join(tree, "beta/left.md"), NOTE("\n\nMine."))),
	],
	[
		"okfit's commit in a worktree whose status cannot be read",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantLeftover(world, "fix-a");
				yield* commitIn(tree, okfitMessage("fix-a"));
				const index = yield* GitFixture.git(tree, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
				writeFileSync(index.trim(), "not an index");
			}),
	],
];

layer(submitPlatform)("clearReplayLeftovers", (it) => {
	for (const [when, plant] of KILLED) {
		it.effect(`a run killed ${when}: the next submit cleans up and goes through`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* plant(world);
				const outcome = yield* submitFixA(world);
				assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
				yield* cleared(world);
			}).pipe(Effect.provide(github.layer));
		});
	}

	for (const [what, plant] of FOREIGN) {
		it.effect(`${what} is left alone: branch-exists`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* plant(world);
				const before = { ...(yield* leftovers(world)), tip: yield* tipOf(world) };
				const outcome = yield* submitFixA(world);
				assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
				if (outcome._tag === "Failed") assert.strictEqual(outcome.operation, "branch-exists");
				assert.deepStrictEqual({ ...(yield* leftovers(world)), tip: yield* tipOf(world) }, before);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("a person's commit on a leftover worktree's detached HEAD: the worktree stays", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const tree = yield* plantLeftover(world, "fix-a", { detached: true });
			yield* commitIn(tree, "my work");
			yield* clearReplayLeftovers(world.checkout, "main");
			assert.strictEqual((yield* leftovers(world)).extraWorktrees, 1);
		}),
	);

	it.effect(
		"a followed branch the checkout does not have: what a branch holds cannot be read, so all of it stays",
		() =>
			Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* commitIn(yield* plantLeftover(world, "fix-a"), okfitMessage("fix-a"));
				const before = yield* leftovers(world);
				yield* clearReplayLeftovers(world.checkout, "gone");
				assert.deepStrictEqual(yield* leftovers(world), before);
			}),
	);

	it.effect("a followed branch that is no branch name: nothing is read or removed", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* plantLeftover(world, "fix-a");
			const before = yield* leftovers(world);
			yield* clearReplayLeftovers(world.checkout, "main..other");
			assert.deepStrictEqual(yield* leftovers(world), before);
		}),
	);

	it.effect("a killed remote-only repair: the next one cleans up and repairs", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* recordedEntry(world, github);
			yield* plantLeftover(world, "fix-a");
			yield* upstreamAdds(world, { "alpha/index.md": "# changed upstream\n" });
			pullOf(github).standing = { status: "DIRTY" };
			const outcome = onlyOutcome(yield* settleIn(world, github, "remote-only"));
			assert.deepStrictEqual(outcome, { _tag: "Repaired", topic: "fix-a", pr: 1 });
			yield* cleared(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("settle --check removes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* recordedEntry(world, github);
			yield* plantLeftover(world, "fix-a");
			yield* settleIn(world, github, "check");
			assert.strictEqual((yield* leftovers(world)).extraWorktrees, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a checkout another run holds: busy, nothing removed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* plantLeftover(world, "fix-a");
			writeFileSync(join(world.checkout, ".git", "okfit-settle.lock"), JSON.stringify({ pid: 1, at: 0, token: "t" }));
			const outcome = yield* submitFixA(world);
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") assert.strictEqual(outcome.code, "busy");
			assert.strictEqual((yield* leftovers(world)).extraWorktrees, 1);
		}).pipe(Effect.provide(github.layer));
	});
});
