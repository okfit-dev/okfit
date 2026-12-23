/**
 * @module-tag int
 */

import { rmSync } from "node:fs";
import { join } from "node:path";
// Updates refused because the user replaced or reset away the recorded local commit, or committed over it by hand: the
// printed way out, followed as written, keeps what they did and did not commit.
import { assert, layer } from "@effect/vitest";
import { Effect } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	TO_LOCAL,
	TO_SETTLE,
	amendAll,
	bringBack,
	checkFailed,
	commitAll,
	commitFirst,
	commitTracked,
	git,
	longWay,
	lostCommitFirst,
	onABranch,
	only,
	pushedCommit,
	pushedHolds,
	remoteGit,
	resolved,
	strayAnswer,
	strayRefusal,
	takeOut,
	takenOut,
	throughSettle,
	updatedOf,
	wholeChange,
} from "../utils/resolveWorld.js";
import { switchFlakyPlatform } from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor } from "../utils/submitWorld.js";

layer(switchFlakyPlatform)("submitCheckouts: updating a marked entry", (it) => {
	it.effect("the resolution committed by hand: each answer names the commit, and the printed way out keeps it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			const before = yield* world.remote.head("okf/fix-a");
			const tip = yield* git(world, ["rev-parse", "HEAD"]);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const mine = yield* commitAll(world, "my resolution");

			const message = strayRefusal(mine, tip, wholeChange(yield* pushedCommit(world)));
			assert.deepStrictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))), {
				_tag: "AlreadyOpen",
				checkout: "kb",
				pr: 1,
				dropTopic: "fix-a",
				unrecorded: message,
			});
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			assert.deepStrictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))), {
				_tag: "Refused",
				checkout: "kb",
				code: "checkout-moved",
				message,
			});
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");

			yield* git(world, ["branch", "mine"]);
			yield* git(world, ["reset", "-q", tip.slice(0, 12)]);
			assert.isTrue(updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")))).checkoutMoved);
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/new.md"]), "New.");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/idea.md"]), "Beta.");
			assert.strictEqual(yield* git(world, ["rev-parse", "mine"]), mine);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a fix committed on top of the recorded commit: the way out goes back to that commit", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const { localCommit } = yield* checkFailed(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const mine = yield* commitAll(world, "my fix");
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag === "AlreadyOpen" && outcome.unrecorded, strayRefusal(mine, localCommit));
			yield* git(world, ["reset", "-q", localCommit.slice(0, 12)]);
			updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			const pushed = yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]);
			assert.include(pushed, "More.");
			assert.include(pushed, "Fixed.");
		}).pipe(Effect.provide(github.layer));
	});

	// What the user undid of the recorded commit and did not commit: on the longer way out, `git switch` and the settle, or
	// a cherry-pick, would put it back without a word.
	for (const branch of ["okf/local", "mine"] as const) {
		for (const change of ["a deletion", "a staged deletion", "a staged revert"] as const) {
			it.effect(
				`the recorded commit replaced on ${branch}, ${change} of a part of it not committed: it is kept`,
				() => {
					const github = fakeGitHub();
					return Effect.gen(function* () {
						const world = yield* makeWorld();
						yield* world.write("alpha/other.md", NOTE("\n\nBad."));
						const { localCommit } = yield* checkFailed(world, github);
						if (branch === "mine") {
							yield* git(world, ["switch", "-q", "-c", branch]);
							yield* git(world, ["reset", "-q", "--soft", "HEAD~1"]);
						}
						yield* world.write("beta/idea.md", NOTE("\n\nFixed."));
						const mine = yield* branch === "mine" ? commitAll(world, "my fix") : amendAll(world);
						if (change === "a deletion") rmSync(join(world.checkout, "alpha/other.md"));
						else if (change === "a staged deletion") yield* git(world, ["rm", "-q", "alpha/other.md"]);
						else yield* git(world, ["checkout", "-q", "main", "--", "alpha/idea.md"]);

						const first = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
						assert.strictEqual(strayAnswer(first), commitFirst([mine]));
						const rest = yield* commitTracked(world);
						const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
						const way = branch === "mine" ? TO_LOCAL : TO_SETTLE;
						assert.strictEqual(answer, longWay(way, [mine, rest], [], takenOut(localCommit, rest)));
						yield* git(world, ["branch", "saved"]);
						yield* branch === "mine" ? git(world, ["switch", "-q", "okf/local"]) : throughSettle(world, github);
						yield* bringBack(world, answer);
						updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
						yield* pushedHolds(world, [["beta/idea.md", "Fixed."]]);
						if (change === "a staged revert") {
							assert.notInclude(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
							yield* pushedHolds(world, [["alpha/other.md", "Bad."]]);
						} else {
							const pushed = yield* remoteGit(world, ["ls-tree", "-r", "--name-only", "okf/fix-a"]);
							assert.notInclude(pushed, "alpha/other.md");
							yield* pushedHolds(world, [["alpha/idea.md", "More."]]);
						}
						yield* onABranch(world, [mine, rest]);
					}).pipe(Effect.provide(github.layer));
				},
			);
		}
	}

	// The same with nothing committed after the reset: `HEAD` then holds no commit of the user's to name.
	for (const branch of ["okf/local", "mine"] as const) {
		for (const change of [
			"a deletion",
			"a staged deletion",
			"a staged revert",
			"a deletion beside a new file",
		] as const) {
			it.effect(
				`the recorded commit reset away on ${branch}, ${change} of a part of it not committed: it is kept`,
				() => {
					const github = fakeGitHub();
					return Effect.gen(function* () {
						const world = yield* makeWorld();
						yield* world.write("alpha/other.md", NOTE("\n\nBad."));
						yield* world.write("alpha/third.md", NOTE("\n\nThird."));
						const { localCommit } = yield* checkFailed(world, github);
						yield* pushedHolds(world, [["alpha/other.md", "Bad."]]);
						if (branch === "mine") yield* git(world, ["switch", "-q", "-c", branch]);
						// After a mixed reset the commit's new files are untracked, which is then all that git shows.
						const untracked = change === "a deletion beside a new file";
						yield* git(world, ["reset", "-q", untracked ? "--mixed" : "--soft", "HEAD~1"]);
						if (untracked) yield* git(world, ["checkout", "-q", "--", "alpha/idea.md"]);
						else yield* world.write("beta/idea.md", NOTE("\n\nFixed."));
						if (change === "a staged deletion") yield* git(world, ["rm", "-q", "-f", "alpha/other.md"]);
						else if (change === "a staged revert") yield* git(world, ["checkout", "-q", "main", "--", "alpha/idea.md"]);
						else rmSync(join(world.checkout, "alpha/other.md"));

						const first = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
						assert.strictEqual(first._tag, "Refused");
						assert.strictEqual(strayAnswer(first), lostCommitFirst(localCommit));
						const mine = yield* commitAll(world, "my fix");
						const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
						const way = branch === "mine" ? TO_LOCAL : TO_SETTLE;
						assert.strictEqual(answer, longWay(way, [mine], [], takenOut(localCommit, mine)));
						yield* git(world, ["branch", "saved"]);
						yield* branch === "mine" ? git(world, ["switch", "-q", "okf/local"]) : throughSettle(world, github);
						yield* bringBack(world, answer);
						const reverted = change === "a staged revert" || untracked;
						if (reverted) {
							assert.include(yield* git(world, ["diff", localCommit, mine, "--", "alpha/idea.md"]), "-More.");
							yield* git(world, ["checkout", "-q", "main", "--", "alpha/idea.md"]);
						}
						if (change !== "a staged revert") yield* takeOut(world, answer, "alpha/other.md");
						updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
						yield* pushedHolds(world, [["alpha/third.md", "Third."]]);
						if (!untracked) yield* pushedHolds(world, [["beta/idea.md", "Fixed."]]);
						if (reverted) assert.notInclude(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
						else yield* pushedHolds(world, [["alpha/idea.md", "More."]]);
						if (change === "a staged revert") yield* pushedHolds(world, [["alpha/other.md", "Bad."]]);
						else {
							const pushed = yield* remoteGit(world, ["ls-tree", "-r", "--name-only", "okf/fix-a"]);
							assert.notInclude(pushed, "alpha/other.md");
						}
						yield* onABranch(world, [mine]);
					}).pipe(Effect.provide(github.layer));
				},
			);
		}
	}

	it.effect("okf/local reset, then left for a branch of the user's: each answer works and the deletion is kept", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/other.md", NOTE("\n\nBad."));
			const { localCommit } = yield* checkFailed(world, github);
			yield* git(world, ["reset", "-q", "--soft", "HEAD~1"]);
			yield* git(world, ["rm", "-q", "-f", "alpha/other.md"]);
			yield* git(world, ["switch", "-q", "-c", "mine"]);
			const submit = submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(Effect.map(only));
			assert.strictEqual(strayAnswer(yield* submit), lostCommitFirst(localCommit));
			const mine = yield* commitAll(world, "my fix");
			const away = strayAnswer(yield* submit);
			assert.strictEqual(away, longWay(TO_LOCAL, [mine], [], takenOut(localCommit, mine)));
			yield* git(world, ["branch", "saved"]);
			yield* git(world, ["switch", "-q", "okf/local"]);
			yield* bringBack(world, away);
			// okf/local lost the recorded commit too, so what was brought back is asked for as a commit there.
			assert.strictEqual(strayAnswer(yield* submit), lostCommitFirst(localCommit));
			const again = yield* commitAll(world, "my fix again");
			const answer = strayAnswer(yield* submit);
			assert.strictEqual(answer, longWay(TO_SETTLE, [again], [], takenOut(localCommit, again)));
			yield* git(world, ["branch", "saved-two"]);
			yield* throughSettle(world, github);
			yield* bringBack(world, answer);
			yield* takeOut(world, answer, "alpha/other.md");
			updatedOf(yield* submit);
			assert.notInclude(yield* remoteGit(world, ["ls-tree", "-r", "--name-only", "okf/fix-a"]), "alpha/other.md");
			yield* pushedHolds(world, [["alpha/idea.md", "More."]]);
		}).pipe(Effect.provide(github.layer));
	});
});
