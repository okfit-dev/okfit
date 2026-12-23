/**
 * @module-tag int
 */

// Updates refused while a branch of the user's stands on okfit's older commit of the change, with a clean checkout and with
// another edit: the way out keeps every earlier fix.
import { assert, layer } from "@effect/vitest";
import { Effect } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	AND_RETURN,
	TO_LOCAL,
	bringBack,
	checkFailed,
	commitAll,
	failsAgain,
	git,
	headAt,
	longWay,
	onABranch,
	only,
	pushedCommit,
	pushedHolds,
	strayAnswer,
	strayRefusal,
	takenOut,
	updatedOf,
	wholeChange,
} from "../utils/resolveWorld.js";
import { fetchMain, pullOf, readRecord, settleIn, switchFlakyPlatform } from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, upstreamAdds } from "../utils/submitWorld.js";

layer(switchFlakyPlatform)("submitCheckouts: updating a marked entry", (it) => {
	for (const dirty of [false, true]) {
		const how = dirty ? "with another edit" : "clean";
		it.effect(
			`a branch at okfit's older commit after an update, the checkout ${how}: the way out keeps the earlier fix`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const { localCommit: older } = yield* checkFailed(world, github);
					yield* git(world, ["branch", "mine"]);
					yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFix one."));
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const recorded = yield* failsAgain(world, github, older);

					yield* git(world, ["switch", "-q", "mine"]);
					yield* world.write("beta/idea.md", NOTE("\n\nFix two."));
					const mine = yield* commitAll(world, "fix two");
					if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
					const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(outcome._tag, dirty ? "Refused" : "AlreadyOpen");
					assert.strictEqual(strayAnswer(outcome), longWay(TO_LOCAL, [mine], [older], takenOut(recorded, mine)));
					yield* git(world, ["branch", "saved"]);
					yield* git(world, ["switch", "-q", "okf/local"]);
					yield* bringBack(world, strayAnswer(outcome));
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					yield* pushedHolds(world, [
						["alpha/idea.md", "More."],
						["alpha/idea.md", "Fix one."],
						["beta/idea.md", "Fix two."],
						...(dirty ? [["alpha/third.md", "Third."] as const] : []),
					]);
					yield* onABranch(world, [mine]);
				}).pipe(Effect.provide(github.layer));
			},
		);

		it.effect(
			`the same with fix two in the file fix one is in, the checkout ${how}: the clash shows, both stay`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const { localCommit: older } = yield* checkFailed(world, github);
					yield* git(world, ["branch", "mine"]);
					yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFix one."));
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const recorded = yield* failsAgain(world, github, older);

					yield* git(world, ["switch", "-q", "mine"]);
					yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFix two."));
					const mine = yield* commitAll(world, "fix two");
					if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
					const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(strayAnswer(outcome), longWay(TO_LOCAL, [mine], [older], takenOut(recorded, mine)));
					yield* git(world, ["branch", "saved"]);
					yield* git(world, ["switch", "-q", "okf/local"]);
					const both = NOTE("\n\nMore.\n\nFix one.\n\nFix two.");
					yield* bringBack(world, strayAnswer(outcome), ["alpha/idea.md", both]);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					yield* pushedHolds(world, [
						["alpha/idea.md", "More."],
						["alpha/idea.md", "Fix one."],
						["alpha/idea.md", "Fix two."],
						...(dirty ? [["alpha/third.md", "Third."] as const] : []),
					]);
					yield* onABranch(world, [mine]);
				}).pipe(Effect.provide(github.layer));
			},
		);

		it.effect(`only okfit's older commit and a merge on a branch, the checkout ${how}: neither is to be picked`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const { localCommit: older } = yield* checkFailed(world, github);
				yield* git(world, ["branch", "mine"]);
				yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFix one."));
				updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				const recorded = yield* failsAgain(world, github, older);
				yield* git(world, ["switch", "-q", "mine"]);
				if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
				const alone = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(strayAnswer(alone), longWay(TO_LOCAL, [], [older], takenOut(recorded, older)));

				yield* upstreamAdds(world, { "alpha/new.md": NOTE("\n\nUpstream.") });
				yield* fetchMain(world);
				yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "origin/main"]);
				const merge = yield* git(world, ["rev-parse", "HEAD"]);
				const merged = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")))) ?? "";
				assert.notInclude(merged, "cherry-pick");
				assert.include(merged, `bring back by hand what you changed in a merge itself (${merge.slice(0, 12)}),`);
				assert.include(merged, `an earlier version okfit made of a change in flight (${older.slice(0, 12)})`);
				yield* git(world, ["branch", "saved"]);
				yield* git(world, ["switch", "-q", "okf/local"]);
				yield* world.write("beta/idea.md", NOTE("\n\nFix two."));
				updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				yield* pushedHolds(world, [
					["alpha/idea.md", "Fix one."],
					["beta/idea.md", "Fix two."],
				]);
			}).pipe(Effect.provide(github.layer));
		});

		it.effect(
			`two failed checks fixed on one branch of the user's, the checkout ${how}: the way out keeps both fixes`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const { localCommit: older } = yield* checkFailed(world, github);
					yield* git(world, ["switch", "-q", "-c", "mine"]);
					yield* world.write("beta/idea.md", NOTE("\n\nFix one."));
					const first = yield* commitAll(world, "fix one");
					const one = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(strayAnswer(one), strayRefusal(first, older, AND_RETURN));
					yield* git(world, ["branch", "saved"]);
					yield* git(world, ["reset", "-q", older.slice(0, 12)]);
					yield* git(world, ["switch", "-q", "okf/local"]);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const recorded = yield* failsAgain(world, github, older);

					yield* git(world, ["switch", "-q", "mine"]);
					yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
					const second = yield* commitAll(world, "fix two");
					// In the file the first fix is in.
					yield* world.write("beta/idea.md", NOTE("\n\nFix three."));
					const third = yield* commitAll(world, "fix three");
					if (dirty) yield* world.write("alpha/fourth.md", NOTE("\n\nFourth."));
					const two = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(two._tag, dirty ? "Refused" : "AlreadyOpen");
					assert.strictEqual(strayAnswer(two), longWay(TO_LOCAL, [second, third], [older], takenOut(recorded, third)));
					yield* git(world, ["branch", "saved-two"]);
					yield* git(world, ["switch", "-q", "okf/local"]);
					yield* bringBack(world, strayAnswer(two), ["beta/idea.md", NOTE("\n\nFix one.\n\nFix three.")]);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					yield* pushedHolds(world, [
						["alpha/idea.md", "More."],
						["beta/idea.md", "Fix one."],
						["alpha/third.md", "Fix two."],
						["beta/idea.md", "Fix three."],
						...(dirty ? [["alpha/fourth.md", "Fourth."] as const] : []),
					]);
					yield* onABranch(world, [first, second, third]);
				}).pipe(Effect.provide(github.layer));
			},
		);

		// The closest states in which a reset is offered, or could be, over okfit's older commit of the change.
		it.effect(
			`okf/local merged into a branch at okfit's older commit, the checkout ${how}: the reset keeps the earlier fix`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const { localCommit: older } = yield* checkFailed(world, github);
					yield* git(world, ["branch", "mine"]);
					yield* world.write("alpha/other.md", NOTE("\n\nFix one."));
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const recorded = yield* failsAgain(world, github, older);

					yield* git(world, ["switch", "-q", "mine"]);
					yield* world.write("beta/idea.md", NOTE("\n\nFix two."));
					const mine = yield* commitAll(world, "fix two");
					yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "okf/local"]);
					const merge = yield* git(world, ["rev-parse", "HEAD"]);
					if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
					const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")))) ?? "";
					assert.include(
						answer,
						`git -C kb reset ${recorded.slice(0, 12)}, which leaves the files as they are,${AND_RETURN}`,
					);
					yield* git(world, ["branch", "saved"]);
					yield* git(world, ["reset", "-q", recorded.slice(0, 12)]);
					yield* git(world, ["switch", "-q", "okf/local"]);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					yield* pushedHolds(world, [
						["alpha/idea.md", "More."],
						["alpha/other.md", "Fix one."],
						["beta/idea.md", "Fix two."],
						...(dirty ? [["alpha/third.md", "Third."] as const] : []),
					]);
					yield* onABranch(world, [mine, merge]);
				}).pipe(Effect.provide(github.layer));
			},
		);

		it.effect(
			`none recorded, the resolution on okf/local and HEAD at okfit's older commit, ${how}: back to okf/local first`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const { localCommit: older } = yield* checkFailed(world, github);
					yield* git(world, ["branch", "mine"]);
					yield* world.write("alpha/other.md", NOTE("\n\nFix one."));
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					yield* headAt(world, github, "okf/fix-a");
					github.failedChecks.clear();
					yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
					pullOf(github).standing = { status: "DIRTY" };
					yield* settleIn(world, github, "foreground");
					const marked = (yield* readRecord(world)).entries[0];
					assert.strictEqual(marked?.state, "needs-resolution");
					assert.strictEqual(marked?.localCommit, "", "the change is working edits");
					const tip = yield* git(world, ["rev-parse", "HEAD"]);
					yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
					const resolution = yield* commitAll(world, "my resolution");

					yield* git(world, ["switch", "-q", "mine"]);
					yield* world.write("beta/idea.md", NOTE("\n\nFix two."));
					const mine = yield* commitAll(world, "fix two");
					if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
					const away = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					const whole = wholeChange(yield* pushedCommit(world));
					assert.strictEqual(strayAnswer(away), longWay(TO_LOCAL, [mine], [older], whole));
					yield* git(world, ["branch", "saved"]);
					yield* git(world, ["switch", "-q", "okf/local"]);
					yield* bringBack(world, strayAnswer(away));
					const back = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(strayAnswer(back), strayRefusal(resolution, tip, whole));
					yield* git(world, ["branch", "saved-two"]);
					yield* git(world, ["reset", "-q", tip.slice(0, 12)]);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					yield* pushedHolds(world, [
						["alpha/idea.md", "Other."],
						["alpha/idea.md", "More."],
						["alpha/other.md", "Fix one."],
						["beta/idea.md", "Fix two."],
						...(dirty ? [["alpha/third.md", "Third."] as const] : []),
					]);
					yield* onABranch(world, [mine, resolution]);
				}).pipe(Effect.provide(github.layer));
			},
		);
	}
});
