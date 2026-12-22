/**
 * @module-tag int
 */

// A killed settle or submit leaves its side worktree registered in the checkout, on a branch the next move needs. The
// next move clears what is provably okfit's own, and never a worktree of the user's.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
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

const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@t"];

const gitIn = (world: SettleWorld, args: ReadonlyArray<string>) =>
	GitFixture.git(world.checkout, [...args]).pipe(Effect.map((out) => out.trim()));

/** The side branch at `HEAD` plus one commit such as a killed build leaves, which no record names. Its sha. */
const leaveBuilt = (world: SettleWorld) =>
	Effect.gen(function* () {
		const message = "okfit: in flight on okf/fix-b\n\nOkfit-Topic: fix-b\nOkfit-Branch: okf/fix-b";
		const args = [...IDENTITY, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", message];
		const commit = yield* gitIn(world, args);
		yield* gitIn(world, ["branch", SIDE, commit]);
		return commit;
	});

/** The next settle refuses, names the side branch's `commit`, and leaves it and the checkout as they were. */
const keepsSide = (world: SettleWorld, github: SettleGitHub, commit: string) =>
	Effect.gen(function* () {
		const head = yield* gitIn(world, ["rev-parse", "HEAD"]);
		const outcome = onlyOutcome(yield* settleIn(world, github, "foreground"));
		assert.strictEqual(outcome._tag, "Failed");
		assert.include(JSON.stringify(outcome), `${SIDE} holds commits okfit did not record (${commit.slice(0, 12)})`);
		assert.strictEqual(yield* gitIn(world, ["rev-parse", `refs/heads/${SIDE}`]), commit);
		assert.strictEqual(yield* gitIn(world, ["rev-parse", "HEAD"]), head);
		return outcome;
	});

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

	it.effect("the branch holds a commit a killed build made and never recorded: removed, and the Land runs", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			yield* leaveBuilt(world);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
			assert.deepStrictEqual(yield* settleLeftovers(world), { extraWorktrees: 0, refs: "" });
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the branch holds a commit of the user's: kept, and the way out the refusal prints works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			yield* leaveBuilt(world);
			yield* gitIn(world, ["checkout", "-q", SIDE]);
			yield* world.write("alpha/mine.md", NOTE("\n\nMine."));
			yield* gitIn(world, ["add", "--", "alpha/mine.md"]);
			yield* gitIn(world, [...IDENTITY, "commit", "-q", "-m", "mine"]);
			const mine = yield* gitIn(world, ["rev-parse", "HEAD"]);
			yield* gitIn(world, ["checkout", "-q", "okf/local"]);
			yield* keepsSide(world, github, mine);

			yield* gitIn(world, ["branch", "mine", SIDE]);
			yield* gitIn(world, ["branch", "-D", SIDE]);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
			assert.strictEqual(yield* gitIn(world, ["rev-parse", "refs/heads/mine"]), mine);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the user committed in the leftover worktree: it stays with its branch, and the way out names it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			const tree = yield* addTree(world, "okfit-submit-abc123");
			yield* GitFixture.git(tree, [...IDENTITY, "commit", "-q", "--allow-empty", "-m", "mine"]);
			writeFileSync(join(tree, "unsaved.md"), "unsaved\n");
			const mine = yield* gitIn(world, ["rev-parse", SIDE]);
			const outcome = yield* keepsSide(world, github, mine);
			assert.include(JSON.stringify(outcome), "remove the worktree on it");
			assert.strictEqual(readFileSync(join(tree, "unsaved.md"), "utf8"), "unsaved\n");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the branch holds a commit of okfit's the user amended: kept, though it carries okfit's message", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			yield* leaveBuilt(world);
			yield* gitIn(world, ["checkout", "-q", SIDE]);
			yield* world.write("alpha/mine.md", NOTE("\n\nMine."));
			yield* gitIn(world, ["add", "--", "alpha/mine.md"]);
			// An amend keeps the author time; the explicit one stands for a commit made earlier than this second.
			const date = "2026-01-01T00:00:00Z";
			yield* gitIn(world, [...IDENTITY, "commit", "-q", "--amend", "--no-edit", "--date", date]);
			const amended = yield* gitIn(world, ["rev-parse", "HEAD"]);
			yield* gitIn(world, ["checkout", "-q", "okf/local"]);
			yield* keepsSide(world, github, amended);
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

	it.effect("a file in a detached tree at okfit's own temporary paths: the tree stays, and the Land runs", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			const trees = ["okfit-submit-abc123", "okfit-settle-abc123"].map((name) => join(world.dir, name, "tree"));
			for (const tree of trees) {
				yield* gitIn(world, ["worktree", "add", "-q", "--detach", tree, "HEAD"]);
				writeFileSync(join(tree, "mine.md"), "mine\n");
			}
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
			for (const tree of trees) assert.strictEqual(readFileSync(join(tree, "mine.md"), "utf8"), "mine\n");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a leftover tree a person switched to a branch of their own: it stays with its files, the Land runs",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* landing(github);
				const trees = ["okfit-submit-abc123", "okfit-settle-abc123"].map((name) => join(world.dir, name, "tree"));
				for (const [at, tree] of trees.entries()) {
					yield* gitIn(world, ["worktree", "add", "-q", "--detach", tree, "HEAD"]);
					yield* GitFixture.git(tree, ["switch", "-q", "-c", `mine-${at}`]);
					writeFileSync(join(tree, "mine.md"), "mine\n");
				}
				assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
				for (const tree of trees) assert.strictEqual(readFileSync(join(tree, "mine.md"), "utf8"), "mine\n");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"a person's commit in a detached tree at okfit's own temporary paths: the tree stays, the Land runs",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* landing(github);
				const trees = ["okfit-submit-abc123", "okfit-settle-abc123"].map((name) => join(world.dir, name, "tree"));
				const mine: Array<string> = [];
				for (const [at, tree] of trees.entries()) {
					yield* gitIn(world, ["worktree", "add", "-q", "--detach", tree, "HEAD"]);
					yield* GitFixture.git(tree, [...IDENTITY, "commit", "-q", "--allow-empty", "-m", `mine ${at}`]);
					mine.push((yield* GitFixture.git(tree, ["rev-parse", "HEAD"])).trim());
				}
				assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
				for (const [at, tree] of trees.entries()) {
					assert.strictEqual((yield* GitFixture.git(tree, ["rev-parse", "HEAD"])).trim(), mine[at]);
				}
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a detached tree whose commits cannot be read stays", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* landing(github);
			const tree = join(world.dir, "okfit-settle-abc123", "tree");
			yield* gitIn(world, ["worktree", "add", "-q", "--detach", tree, "HEAD"]);
			yield* GitFixture.git(tree, [...IDENTITY, "commit", "-q", "--allow-empty", "-m", "mine"]);
			const mine = (yield* GitFixture.git(tree, ["rev-parse", "HEAD"])).trim();
			yield* settleIn(world, github, "foreground").pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					revList: (cwd, range, ...rest) =>
						range.endsWith(mine)
							? Effect.fail(GitCommandError.make({ kind: "failed", args: ["rev-list"], cwd, exitCode: 1, stderr: "x" }))
							: real.revList(cwd, range, ...rest),
				})),
			);
			assert.strictEqual((yield* settleLeftovers(world)).extraWorktrees, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a detached tree on a commit okfit pushed, which no record names: removed, as a killed read leaves it",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* landing(github);
				const args = [...IDENTITY, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Edit\n\nOkfit-Topic: fix-b"];
				const tree = join(world.dir, "okfit-settle-abc123", "tree");
				yield* gitIn(world, ["worktree", "add", "-q", "--detach", tree, yield* gitIn(world, args)]);
				assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
				assert.deepStrictEqual(yield* settleLeftovers(world), { extraWorktrees: 0, refs: "" });
			}).pipe(Effect.provide(github.layer));
		},
	);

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
