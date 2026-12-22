/**
 * @module-tag int
 */

// A killed settle or submit leaves its side worktree registered in the checkout, on a branch the next move needs. The
// next move clears what is provably okfit's own, and never a worktree of the user's.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import { Effect, Option } from "effect";
import { rebuildCheckout } from "../../src/settle/checkout.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	addPull,
	jobFor,
	localEntry,
	mergePull,
	onlyOutcome,
	recordedOf,
	settleIn,
	settleLeftovers,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

const SIDE = "okfit-settle/checkout";

/** A world whose one merged entry waits to land. */
const landing = (github: SettleGitHub) =>
	Effect.gen(function* () {
		const world = yield* makeWorld();
		const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
		addPull(github, 1, "fix-a", a.localCommit);
		mergePull(github, 1);
		yield* writeRecord(world, [a]);
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
		return world;
	});

const addTree = (world: SettleWorld, name: string) => {
	const tree = join(world.dir, name, "tree");
	mkdirSync(join(world.dir, name), { recursive: true });
	return GitFixture.git(world.checkout, ["worktree", "add", "-q", "-b", SIDE, tree, "HEAD"]).pipe(Effect.as(tree));
};

layer(submitPlatform)("settleCheckouts: a killed run's side tree", (it) => {
	for (const [label, deleted] of [
		["still on disk", false],
		["gone from disk", true],
	] as const) {
		it.effect(`the worktree ${label}: removed with its branch, and the Land runs`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* landing(github);
				const tree = yield* addTree(world, "okfit-submit-abc123");
				if (deleted) rmSync(tree, { recursive: true, force: true });
				assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
				assert.deepStrictEqual(yield* settleLeftovers(world), { extraWorktrees: 0, refs: "" });
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("only the branch is left: removed, and the Land runs", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			yield* GitFixture.git(world.checkout, ["branch", SIDE]);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
			assert.deepStrictEqual(yield* settleLeftovers(world), { extraWorktrees: 0, refs: "" });
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("detached trees at okfit's own temporary paths are removed too", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			for (const name of ["okfit-submit-abc123", "okfit-settle-abc123"]) {
				mkdirSync(join(world.dir, name));
				yield* GitFixture.git(world.checkout, [
					"worktree",
					"add",
					"-q",
					"--detach",
					join(world.dir, name, "tree"),
					"HEAD",
				]);
			}
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
			assert.deepStrictEqual(yield* settleLeftovers(world), { extraWorktrees: 0, refs: "" });
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a killed replay's tree on its own branch is not taken here: the tree is the proof its branch is okfit's",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* landing(github);
				mkdirSync(join(world.dir, "okfit-submit-abc123"));
				const tree = join(world.dir, "okfit-submit-abc123", "tree");
				yield* GitFixture.git(world.checkout, ["worktree", "add", "-q", "-b", "okfit-submit/fix-z", tree, "HEAD"]);
				const job = yield* jobFor(world);
				yield* rebuildCheckout(job, {
					keep: [],
					marked: Option.none(),
					withdraw: Option.none(),
					recorded: recordedOf(world),
				});
				assert.strictEqual((yield* settleLeftovers(world)).extraWorktrees, 1);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a worktree okfit did not make on that branch is left alone, and the move is refused", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			const tree = yield* addTree(world, "my-own-place");
			writeFileSync(join(tree, "mine.md"), "mine\n");
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Failed");
			assert.strictEqual(readFileSync(join(tree, "mine.md"), "utf8"), "mine\n");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a run that does not get the lock removes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			yield* addTree(world, "okfit-submit-abc123");
			writeFileSync(join(world.checkout, ".git", "okfit-settle.lock"), JSON.stringify({ pid: 1, at: 0, token: "t" }));
			const reports = yield* settleIn(world, github, "foreground");
			assert.deepStrictEqual(reports, [{ _tag: "Busy", checkout: "kb" }]);
			assert.strictEqual((yield* settleLeftovers(world)).extraWorktrees, 1);
		}).pipe(Effect.provide(github.layer));
	});
});
