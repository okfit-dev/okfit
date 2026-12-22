/**
 * @module-tag int
 */

// settleCheckouts, a push that landed but whose acknowledgement was lost: the branch is read again a bounded number of
// times. Only a read that fails is retried, and a remote that stays unreadable is a failed push, never a repair.
import { assert, layer } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import { Effect, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";
import { lostAck, lostAckPlatform } from "../utils/settleFollowups.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import { onlyOutcome, pullOf, pushOnBranch, readRecord, recordedEntry, settleIn } from "../utils/settleWorld.js";
import { fakeGitHub, makeWorld, upstreamAdds } from "../utils/submitWorld.js";

/** A background settle run whose push loses its acknowledgement. The retry waits on the clock, so it runs on the live one. */
const settleLosing = (
	world: SettleWorld,
	github: SettleGitHub,
	failedReads: number,
	next: Effect.Effect<unknown> = Effect.void,
) =>
	Effect.suspend(() => {
		Object.assign(lostAck, { on: true, failedReads, reads: 0, pushed: false, next });
		return TestClock.withLive(settleIn(world, github, "remote-only"));
	}).pipe(
		Effect.ensuring(
			Effect.sync(() => {
				lostAck.on = false;
			}),
		),
	);

/** A recorded entry whose pull request conflicts with the moved base, so settle rebuilds and pushes it. */
const dirtyEntry = (github: SettleGitHub) =>
	Effect.gen(function* () {
		const world = yield* makeWorld();
		const entry = yield* recordedEntry(world, github);
		yield* upstreamAdds(world, { "alpha/index.md": "# changed upstream\n" });
		pullOf(github).standing = { status: "DIRTY" };
		return { world, entry };
	});

type Change = (
	world: SettleWorld,
	branch: string,
) => Effect.Effect<unknown, unknown, ChildProcessSpawner.ChildProcessSpawner>;

// What someone else does to okfit's branch between the push and the read after it.
const ANSWERS: ReadonlyArray<readonly [string, Change]> = [
	["another commit", (world, branch) => pushOnBranch(world, branch, { "beta/fix.md": "# mine\n" })],
	["no branch", (world, branch) => GitFixture.git(world.remote.path, ["update-ref", "-d", `refs/heads/${branch}`])],
];

layer(lostAckPlatform)("settleCheckouts: a lost push acknowledgement", (it) => {
	it.effect("the first reads after it fail, a later one answers: recorded as pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const { world, entry } = yield* dirtyEntry(github);
			const outcome = onlyOutcome(yield* settleLosing(world, github, 2));
			assert.deepStrictEqual(outcome, { _tag: "Repaired", topic: "fix-a", pr: 1 });
			assert.strictEqual(lostAck.reads, 3);
			const after = (yield* readRecord(world)).entries[0];
			assert.deepStrictEqual(after?.pushedCommit, Option.some(yield* world.remote.head(entry.branch)));
			assert.strictEqual(after?.rejections, 0);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the remote stays unreadable: the push failure is reported after four reads", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const { world, entry } = yield* dirtyEntry(github);
			const outcome = onlyOutcome(yield* settleLosing(world, github, Number.POSITIVE_INFINITY));
			assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
			if (outcome._tag === "Failed") assert.strictEqual(outcome.operation, "push");
			assert.strictEqual(lostAck.reads, 4);
			assert.deepStrictEqual((yield* readRecord(world)).entries[0]?.pushedCommit, entry.pushedCommit);
		}).pipe(Effect.provide(github.layer));
	});

	for (const [answer, change] of ANSWERS) {
		it.effect(`a read that answers with ${answer} is final: a failed push after that one read`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const { world, entry } = yield* dirtyEntry(github);
				const next = Effect.orDie(change(world, entry.branch)).pipe(
					Effect.provideContext(yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>()),
				);
				const outcome = onlyOutcome(yield* settleLosing(world, github, 0, next));
				assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
				if (outcome._tag === "Failed") assert.strictEqual(outcome.operation, "push");
				assert.strictEqual(lostAck.reads, 1);
				assert.deepStrictEqual((yield* readRecord(world)).entries[0]?.pushedCommit, entry.pushedCommit);
			}).pipe(Effect.provide(github.layer));
		});
	}
});
