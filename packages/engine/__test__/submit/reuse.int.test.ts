/**
 * @module-tag int
 */

// Which remote branch of a topic a submit may put an identical change behind: one no pull request ever had as head,
// or one with an open pull request, never one whose pull requests were all closed or merged.
import { assert, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import type { SubmitOutcome } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import type { SettleGitHub } from "../utils/settleWorld.js";
import { addPull, closePull, onlyOutcome, settleIn, submittedEntry } from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform } from "../utils/submitWorld.js";

const only = (outcomes: ReadonlyArray<SubmitOutcome>): SubmitOutcome => {
	assert.strictEqual(outcomes.length, 1, JSON.stringify(outcomes));
	return outcomes[0] as SubmitOutcome;
};

/** fix-a submitted, its pull request closed and withdrawn, and the same change written again. */
const closedThenRewritten = (github: SettleGitHub) =>
	Effect.gen(function* () {
		const world = yield* makeWorld();
		yield* submittedEntry(world, github);
		closePull(github);
		const reports = yield* settleIn(world, github, "foreground");
		assert.strictEqual(onlyOutcome(reports)._tag, "Withdrawn", JSON.stringify(reports));
		yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
		return world;
	});

layer(submitPlatform)("reusing a topic's remote branch", (it) => {
	it.effect(
		"the same change after its pull request was closed takes the next number; nothing remote is deleted",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* closedThenRewritten(github);
				const old = yield* world.remote.head("okf/fix-a");
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
				if (outcome._tag === "Submitted") {
					assert.strictEqual(outcome.branch, "okf/fix-a-2");
					assert.deepStrictEqual(outcome.pr, Option.some({ number: 2, url: "https://github.com/o/kb/pull/2" }));
				}
				assert.deepStrictEqual(yield* world.remoteHeads, ["main", "okf/fix-a", "okf/fix-a-2"]);
				assert.strictEqual(yield* world.remote.head("okf/fix-a"), old);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a branch with a closed and an open pull request is reused", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* closedThenRewritten(github);
			addPull(github, 2, "fix-a", yield* world.remote.head("okf/fix-a"));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			if (outcome._tag === "Submitted") assert.strictEqual(outcome.branch, "okf/fix-a");
			assert.deepStrictEqual(yield* world.remoteHeads, ["main", "okf/fix-a"]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("GitHub cannot say whose the branch is: Failed, nothing pushed or opened", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* closedThenRewritten(github);
			github.pulls.control.failList = true;
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
			assert.deepStrictEqual(yield* world.remoteHeads, ["main", "okf/fix-a"]);
			assert.strictEqual(github.pulls.pulls.size, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a branch whose content differs asks GitHub nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* closedThenRewritten(github);
			yield* world.write("alpha/idea.md", NOTE("\n\nDifferent."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.notInclude(github.pulls.calls, "list");
		}).pipe(Effect.provide(github.layer));
	});
});
