/**
 * @module-tag int
 */

// Updates refused over commits of the user's, with a clean checkout and with another edit: every commit the answer names
// to bring back, a commit that takes a file out, and the resolution or a fix committed away from okf/local.
import { assert, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	AND_RETURN,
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
	onABranch,
	only,
	pushedCommit,
	pushedHolds,
	remoteGit,
	resolved,
	short,
	strayAnswer,
	strayRefusal,
	takeOut,
	takenOut,
	throughSettle,
	updatedOf,
	wholeChange,
} from "../utils/resolveWorld.js";
import { readIn, switchFlakyPlatform } from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor } from "../utils/submitWorld.js";

layer(switchFlakyPlatform)("submitCheckouts: updating a marked entry", (it) => {
	it.effect("more than five commits of the user's: the way out names every one to bring back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const mine = [yield* amendAll(world)];
			for (const n of [1, 2, 3, 4, 5, 6]) {
				yield* world.write(`beta/n${n}.md`, NOTE(`\n\nNumber ${n}.`));
				mine.push(yield* commitAll(world, `number ${n}`));
			}
			const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			assert.include(answer, ` bring back what your commits change (${short(mine)}), one at a time`);
			yield* git(world, ["branch", "saved"]);
			yield* throughSettle(world, github);
			yield* bringBack(world, answer, ["alpha/idea.md", NOTE("\n\nMore.\n\nFixed.")]);
			updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			yield* pushedHolds(world, [
				["alpha/idea.md", "Fixed."],
				["beta/n6.md", "Number 6."],
			]);
		}).pipe(Effect.provide(github.layer));
	});

	for (const dirty of [false, true]) {
		const how = dirty ? "with another edit" : "clean";
		it.effect(`the recorded commit amended with the fix, the checkout ${how}: the way out pushes the fix`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const { localCommit } = yield* checkFailed(world, github);
				yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
				const amended = yield* amendAll(world);
				if (dirty) yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				const mine = [amended];
				if (dirty) {
					const first = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(first._tag, "Refused");
					assert.strictEqual(strayAnswer(first), commitFirst([amended]));
					mine.push(yield* commitTracked(world));
				}
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(outcome._tag, "AlreadyOpen");
				const last = mine.at(-1) ?? "";
				assert.strictEqual(strayAnswer(outcome), longWay(TO_SETTLE, mine, [], takenOut(localCommit, last)));
				yield* git(world, ["branch", "saved"]);
				yield* throughSettle(world, github);
				yield* bringBack(world, strayAnswer(outcome), ["alpha/idea.md", NOTE("\n\nMore.\n\nFixed.")]);
				updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				yield* pushedHolds(world, [
					["alpha/idea.md", "More."],
					["alpha/idea.md", "Fixed."],
					...(dirty ? [["beta/idea.md", "Beta."] as const] : []),
				]);
				yield* onABranch(world, mine);
			}).pipe(Effect.provide(github.layer));
		});

		for (const [replaced, branch, soft] of [
			["amended on okf/local", "okf/local", false],
			["replaced on okf/local by a commit after a soft reset", "okf/local", true],
			["replaced on a branch of the user's by a commit after a soft reset", "mine", true],
		] as const) {
			it.effect(`the recorded commit ${replaced}, a file of it taken out, ${how}: the way out takes it out`, () => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* world.write("alpha/other.md", NOTE("\n\nBad."));
					const { localCommit } = yield* checkFailed(world, github);
					assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/other.md"]), "Bad.", "control");
					if (branch === "mine") yield* git(world, ["switch", "-q", "-c", branch]);
					if (soft) yield* git(world, ["reset", "-q", "--soft", "HEAD~1"]);
					yield* git(world, ["rm", "-q", "-f", "alpha/other.md"]);
					yield* world.write("beta/idea.md", NOTE("\n\nFixed."));
					const mine = yield* soft ? commitAll(world, "my fix") : amendAll(world);
					if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
					const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const way = branch === "mine" ? TO_LOCAL : TO_SETTLE;
					assert.strictEqual(answer, longWay(way, [mine], [], takenOut(localCommit, mine)));
					yield* git(world, ["branch", "saved"]);
					yield* branch === "mine" ? git(world, ["switch", "-q", "okf/local"]) : throughSettle(world, github);
					yield* bringBack(world, answer);
					assert.include(readIn(world, "alpha/other.md") ?? "", "Bad.", "control: the pick does not take it out");
					yield* takeOut(world, answer, "alpha/other.md");
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					assert.notInclude(yield* remoteGit(world, ["ls-tree", "-r", "--name-only", "okf/fix-a"]), "alpha/other.md");
					yield* pushedHolds(world, [
						["alpha/idea.md", "More."],
						["beta/idea.md", "Fixed."],
						...(dirty ? [["alpha/third.md", "Third."] as const] : []),
					]);
					yield* onABranch(world, [mine]);
				}).pipe(Effect.provide(github.layer));
			});
		}

		for (const kept of ["stashed", "on another branch"] as const) {
			it.effect(
				`none recorded, the resolution ${kept} and a fix on a new branch, ${how}: the reset says what the update replaces`,
				() => {
					const github = fakeGitHub();
					return Effect.gen(function* () {
						const world = yield* makeWorld();
						yield* resolved(world, github);
						const pushed = yield* pushedCommit(world);
						yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
						if (kept === "stashed") {
							yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "stash", "push", "-q"]);
						} else {
							yield* git(world, ["switch", "-q", "-c", "res"]);
							yield* commitAll(world, "my resolution");
						}
						yield* git(world, ["switch", "-q", "-c", "two", "origin/main"]);
						const tip = yield* git(world, ["rev-parse", "HEAD"]);
						yield* world.write("beta/idea.md", NOTE("\n\nFix two."));
						const mine = yield* commitAll(world, "fix two");
						if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
						const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
						assert.strictEqual(strayAnswer(outcome), strayRefusal(mine, tip, wholeChange(pushed)));

						yield* git(world, ["branch", "saved"]);
						yield* git(world, ["reset", "-q", tip.slice(0, 12)]);
						// The printed command brings the change back beside the edits, and shows where it clashes with the base.
						assert.isTrue(
							Option.isNone(yield* git(world, ["cherry-pick", "-n", pushed.slice(0, 12)]).pipe(Effect.option)),
						);
						assert.strictEqual(yield* git(world, ["diff", "--name-only", "--diff-filter=U"]), "alpha/idea.md");
						yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
						yield* git(world, ["add", "alpha/idea.md"]);
						updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
						yield* pushedHolds(world, [
							["alpha/idea.md", "Other."],
							["alpha/idea.md", "More."],
							["beta/idea.md", "Fix two."],
							...(dirty ? [["alpha/third.md", "Third."] as const] : []),
						]);
						yield* onABranch(world, [mine]);
					}).pipe(Effect.provide(github.layer));
				},
			);
		}

		it.effect(`the resolution committed on a branch of the user's, the checkout ${how}: the way out keeps it`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* resolved(world, github);
				const tip = yield* git(world, ["rev-parse", "HEAD"]);
				yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
				yield* git(world, ["switch", "-q", "-c", "mine"]);
				const mine = yield* commitAll(world, "my resolution");
				if (dirty) yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(outcome._tag, dirty ? "Refused" : "AlreadyOpen");
				assert.strictEqual(strayAnswer(outcome), strayRefusal(mine, tip, wholeChange(yield* pushedCommit(world))));
				yield* git(world, ["branch", "saved"]);
				yield* git(world, ["reset", "-q", tip.slice(0, 12)]);
				updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				const pushed = yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]);
				assert.include(pushed, "Other.");
				assert.include(pushed, "More.");
				if (dirty) assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/idea.md"]), "Beta.");
				assert.strictEqual(yield* git(world, ["rev-parse", "saved"]), mine);
			}).pipe(Effect.provide(github.layer));
		});

		it.effect(
			`a fix committed on a branch of the user's, the checkout ${how}: the way out returns to okf/local`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const { localCommit } = yield* checkFailed(world, github);
					yield* git(world, ["switch", "-q", "-c", "mine"]);
					yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
					const mine = yield* commitAll(world, "my fix");
					if (dirty) yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
					const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(strayAnswer(outcome), strayRefusal(mine, localCommit, AND_RETURN));
					yield* git(world, ["branch", "saved"]);
					yield* git(world, ["reset", "-q", localCommit.slice(0, 12)]);
					yield* git(world, ["switch", "-q", "okf/local"]);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const pushed = yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]);
					assert.include(pushed, "More.");
					assert.include(pushed, "Fixed.");
					if (dirty) assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/idea.md"]), "Beta.");
				}).pipe(Effect.provide(github.layer));
			},
		);
	}
});
