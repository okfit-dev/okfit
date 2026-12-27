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

/**
 * What a replay killed before its commit leaves when the followed branch's tip is okfit's own commit for the topic, as a
 * squash merge that keeps the message makes it: the replay's files, not committed yet. Its worktree.
 */
const plantAfterSquash = (world: SettleWorld) =>
	Effect.gen(function* () {
		const squash = join(world.dir, "squash");
		yield* GitFixture.git(world.checkout, ["worktree", "add", "-q", "--detach", squash, "origin/main"]);
		yield* commitIn(squash, "Fix a (#1)\n\nOkfit-Topic: fix-a", "beta/squashed.md");
		yield* GitFixture.git(squash, ["push", "-q", world.remote.path, "HEAD:refs/heads/main"]);
		yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", squash]);
		yield* fetchMain(world);
		const tree = yield* plantLeftover(world, "fix-a");
		writeFileSync(join(tree, "beta/left.md"), NOTE("\n\nLeft."));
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
	[
		"before its commit, when the followed branch's tip is okfit's commit for the topic",
		(world) => Effect.asVoid(plantAfterSquash(world)),
	],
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
		"an uncommitted file on okfit's commit for the topic, in a branch whose reflog is gone",
		(world) =>
			Effect.gen(function* () {
				yield* plantAfterSquash(world);
				yield* GitFixture.git(world.checkout, ["reflog", "expire", "--expire=all", "refs/heads/okfit-submit/fix-a"]);
			}),
	],
	[
		"an uncommitted file over okfit's merged commit, in a branch whose reflog lost its first entry",
		(world) =>
			Effect.gen(function* () {
				const tree = yield* plantMerged(world);
				yield* GitFixture.git(world.checkout, ["reflog", "delete", "refs/heads/okfit-submit/fix-a@{1}"]);
				writeFileSync(join(tree, "beta/mine.md"), NOTE("\n\nMine."));
			}),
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

	it.effect(
		"a branch a kept worktree stands on: branch-exists says to remove that first, and the way out works",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const tree = yield* plantLeftover(world, "fix-a");
				yield* commitIn(tree, okfitMessage("fix-a"));
				writeFileSync(join(tree, "beta/mine.md"), NOTE("\n\nMine."));
				const outcome = yield* submitFixA(world);
				assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
				if (outcome._tag === "Failed") {
					assert.strictEqual(
						outcome.message,
						'the checkout already has a local branch "okfit-submit/fix-a" with a worktree on it; in the checkout, find the worktree with git worktree list, save what you need from both, then run git worktree remove <path> and git branch -D okfit-submit/fix-a, or pick another topic',
					);
				}
				yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", tree]);
				yield* GitFixture.git(world.checkout, ["branch", "-q", "-D", "okfit-submit/fix-a"]);
				assert.strictEqual((yield* submitFixA(world))._tag, "Submitted");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a branch with a person's commit and no worktree: branch-exists names the commands, and they work", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const tree = yield* plantLeftover(world, "fix-a", { tree: join(world.dir, "mine") });
			yield* commitIn(tree, "my work");
			yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", tree]);
			const outcome = yield* submitFixA(world);
			assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
			if (outcome._tag === "Failed") {
				assert.strictEqual(
					outcome.message,
					'the checkout already has a local branch "okfit-submit/fix-a", and okfit cannot tell that it holds no work of yours; in the checkout, see its commits with git log okfit-submit/fix-a --not --remotes, keep them with git branch <name> okfit-submit/fix-a if you need them, then run git branch -D okfit-submit/fix-a, or pick another topic',
				);
			}
			const log = ["log", "--format=%s", "okfit-submit/fix-a", "--not", "--remotes"];
			assert.strictEqual((yield* GitFixture.git(world.checkout, log)).trim(), "my work");
			yield* GitFixture.git(world.checkout, ["branch", "kept", "okfit-submit/fix-a"]);
			yield* GitFixture.git(world.checkout, ["branch", "-q", "-D", "okfit-submit/fix-a"]);
			assert.strictEqual((yield* submitFixA(world))._tag, "Submitted");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a person's commit on a leftover worktree's detached HEAD: the worktree stays", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const tree = yield* plantLeftover(world, "fix-a", { detached: true });
			yield* commitIn(tree, "my work");
			yield* clearReplayLeftovers(world.checkout, "main");
			assert.strictEqual((yield* leftovers(world)).extraWorktrees, 1);
		}),
	);

	// okfit writes no file of its own into a detached worktree. No branch blocks the topic, so the submit goes through.
	for (const [what, spoil] of [
		["an untracked file", (tree: string) => Effect.sync(() => writeFileSync(join(tree, "beta/mine.md"), "mine\n"))],
		["a changed file", (tree: string) => Effect.sync(() => writeFileSync(join(tree, "alpha/idea.md"), "mine\n"))],
		[
			"a status that cannot be read",
			(tree: string) =>
				Effect.map(GitFixture.git(tree, ["rev-parse", "--path-format=absolute", "--git-path", "index"]), (index) =>
					writeFileSync(index.trim(), "not an index"),
				),
		],
	] as const) {
		it.effect(`${what} in a detached leftover worktree: the worktree stays, and the submit goes through`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* spoil(yield* plantLeftover(world, "fix-a", { detached: true }));
				const outcome = yield* submitFixA(world);
				assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
				const { extraWorktrees, refs } = yield* leftovers(world);
				assert.deepStrictEqual({ extraWorktrees, refs }, { extraWorktrees: 1, refs: "" });
			}).pipe(Effect.provide(github.layer));
		});
	}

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
