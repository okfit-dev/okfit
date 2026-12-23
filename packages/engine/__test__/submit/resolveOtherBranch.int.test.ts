/**
 * @module-tag int
 */

// Updates refused while the user's commits are on another branch than okf/local, or the recorded commit is out of reach:
// what the answer asks for first and which way out it offers.
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { Effect } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	TO_LOCAL,
	TO_SETTLE,
	amendAll,
	awayRefusal,
	bringBack,
	checkFailed,
	commitAll,
	commitFirst,
	git,
	gitFailure,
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
	takenOut,
	throughSettle,
	updatedOf,
	wholeChange,
} from "../utils/resolveWorld.js";
import {
	addPull,
	fetchMain,
	localEntry,
	pullOf,
	readRecord,
	settleIn,
	switchFlakyPlatform,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, upstreamAdds } from "../utils/submitWorld.js";

layer(switchFlakyPlatform)("submitCheckouts: updating a marked entry", (it) => {
	for (const gone of [false, true]) {
		it.effect(
			`a fix on the followed branch, okf/local ${gone ? "gone" : "there"}: it is committed on a new branch`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const { localCommit } = yield* checkFailed(world, github);
					yield* git(world, ["switch", "-q", "main"]);
					if (gone) yield* git(world, ["branch", "-q", "-D", "okf/local"]);
					const main = yield* git(world, ["rev-parse", "main"]);
					yield* world.write("beta/idea.md", NOTE("\n\nFixed."));
					const first = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					assert.strictEqual(first, lostCommitFirst(localCommit, "git -C kb switch -c <name>, then "));
					yield* git(world, ["switch", "-q", "-c", "mine"]);
					const mine = yield* commitAll(world, "my fix");
					const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const settle = TO_SETTLE.replace(", delete okf/local", "");
					assert.strictEqual(answer, longWay(gone ? settle : TO_LOCAL, [mine], [], takenOut(localCommit, mine)));
					yield* git(world, ["switch", "-q", gone ? "main" : "okf/local"]);
					if (gone) yield* settleIn(world, github, "foreground");
					yield* bringBack(world, answer);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					yield* pushedHolds(world, [
						["alpha/idea.md", "More."],
						["beta/idea.md", "Fixed."],
					]);
					assert.strictEqual(yield* git(world, ["rev-parse", "main"]), main);
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	for (const committed of [true, false]) {
		it.effect(
			`git status unreadable, the user's fix ${committed ? "" : "not "}committed: a commit is asked for`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* world.write("alpha/other.md", NOTE("\n\nBad."));
					const { localCommit } = yield* checkFailed(world, github);
					yield* world.write("beta/idea.md", NOTE("\n\nFixed."));
					if (!committed) yield* git(world, ["reset", "-q", "--soft", "HEAD~1"]);
					const mine = committed ? yield* amendAll(world) : "";
					yield* git(world, ["rm", "-q", "-f", "alpha/other.md"]);
					const answer = strayAnswer(
						only(
							yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(
								Effect.updateService(Git, (real) => ({
									...real,
									// The read of the way out alone: the one that asks for untracked files by name.
									status: (cwd, options) =>
										options?.untrackedFiles === undefined
											? real.status(cwd, options)
											: Effect.fail(gitFailure(cwd, "status")),
								})),
							),
						),
					);
					assert.strictEqual(
						answer,
						(committed ? commitFirst([mine]) : lostCommitFirst(localCommit)).replace(
							"the checkout also has changes that are not committed,",
							"the checkout may also have changes that are not committed (git status could not be read there),",
						),
					);
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	it.effect("amended on okf/local, then on a branch of the user's: first back to okf/local, whose answer works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const { localCommit } = yield* checkFailed(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const amended = yield* amendAll(world);
			yield* git(world, ["switch", "-q", "-c", "mine"]);
			const away = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(strayAnswer(away), longWay(TO_LOCAL, [amended], [], takenOut(localCommit, amended)));
			yield* git(world, ["switch", "-q", "okf/local"]);
			const back = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(strayAnswer(back), longWay(TO_SETTLE, [amended], [], takenOut(localCommit, amended)));
			yield* throughSettle(world, github);
			yield* bringBack(world, strayAnswer(back), ["alpha/idea.md", NOTE("\n\nMore.\n\nFixed.")]);
			updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			yield* pushedHolds(world, [
				["alpha/idea.md", "More."],
				["alpha/idea.md", "Fixed."],
			]);
			yield* onABranch(world, [amended]);
		}).pipe(Effect.provide(github.layer));
	});

	for (const [on, stand] of [
		["main", (base: string) => `put the followed branch back to its origin with git -C kb reset --keep ${base}`],
		["mine", () => "switch to the followed branch"],
	] as const) {
		it.effect(`a fix committed on ${on} with okf/local gone: the way out has a settle put the change back`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* checkFailed(world, github);
				yield* git(world, ["switch", "-q", "-C", on]);
				yield* git(world, ["branch", "-q", "-D", "okf/local"]);
				const fixed = NOTE("\n\nMore.\n\nFixed.");
				yield* world.write("alpha/idea.md", fixed);
				yield* commitAll(world, "my fix");
				const base = (yield* git(world, ["rev-parse", "origin/main"])).slice(0, 12);
				const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.include(answer, `${stand(base)} and run okfit bundles settle kb, which puts back`);
				yield* git(world, ["branch", "saved"]);
				yield* git(world, on === "main" ? ["reset", "-q", "--keep", base] : ["switch", "-q", "main"]);
				yield* settleIn(world, github, "foreground");
				yield* world.write("alpha/idea.md", fixed);
				updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "Fixed.");
			}).pipe(Effect.provide(github.layer));
		});
	}

	for (const dirty of [false, true]) {
		const how = dirty ? "with another edit" : "clean";
		for (const [from, start] of [
			["the followed branch", ["switch", "-q", "main"]],
			["a new branch at its origin", ["switch", "-q", "-c", "mine", "origin/main"]],
			["okf/local after a hard reset", ["reset", "-q", "--hard", "origin/main"]],
		] as const) {
			it.effect(
				`a fix committed from ${from}, the checkout ${how}: the way out keeps the pull request's change`,
				() => {
					const github = fakeGitHub();
					return Effect.gen(function* () {
						const world = yield* makeWorld();
						const { localCommit } = yield* checkFailed(world, github);
						yield* git(world, start);
						yield* world.write("beta/idea.md", NOTE("\n\nMy fix."));
						const mine = yield* commitAll(world, "my fix");
						if (dirty) yield* world.write("alpha/third.md", NOTE("\n\nThird."));
						const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
						assert.strictEqual(outcome._tag, dirty ? "Refused" : "AlreadyOpen");
						const answer = strayAnswer(outcome) ?? "";
						assert.include(answer, `(${mine.slice(0, 12)})`);
						// The files never held the recorded change, so a reset to its commit would read as undoing it.
						assert.notInclude(answer, ` reset ${localCommit.slice(0, 12)}`);
						yield* git(world, ["branch", "saved"]);
						if (start[0] === "reset") {
							assert.include(answer, "switch to the followed branch, delete okf/local and run okfit bundles settle kb");
							yield* git(world, ["switch", "-q", "main"]);
							yield* git(world, ["branch", "-q", "-D", "okf/local"]);
							yield* settleIn(world, github, "foreground");
						} else {
							assert.include(
								answer,
								"return to okf/local with git -C kb switch okf/local, then bring back what your commits",
							);
							yield* git(world, ["switch", "-q", "okf/local"]);
						}
						yield* bringBack(world, answer);
						updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
						assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
						assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/idea.md"]), "My fix.");
						if (dirty) assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/third.md"]), "Third.");
					}).pipe(Effect.provide(github.layer));
				},
			);
		}

		it.effect(
			`the resolution committed on okf/local, then on main, ${how}: back to okf/local, whose answer works`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* resolved(world, github);
					const tip = yield* git(world, ["rev-parse", "HEAD"]);
					yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
					const mine = yield* commitAll(world, "my resolution");
					yield* git(world, ["switch", "-q", "main"]);
					if (dirty) yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
					const away = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(away._tag, dirty ? "Refused" : "AlreadyOpen");
					assert.strictEqual(strayAnswer(away), awayRefusal(mine));
					yield* git(world, ["switch", "-q", "okf/local"]);
					const back = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
					assert.strictEqual(strayAnswer(back), strayRefusal(mine, tip, wholeChange(yield* pushedCommit(world))));
					yield* git(world, ["branch", "saved"]);
					yield* git(world, ["reset", "-q", tip.slice(0, 12)]);
					updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
					const pushed = yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]);
					assert.include(pushed, "Other.");
					assert.include(pushed, "More.");
					if (dirty) assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/idea.md"]), "Beta.");
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	it.effect("one of two recorded commits amended, the other lost: no reset, which would undo the lost one", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const { localCommit } = yield* checkFailed(world, github);
			const marked = (yield* readRecord(world)).entries;
			const other = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			addPull(github, 2, "fix-b", other.localCommit);
			pullOf(github, 2).standing = { review: "REVIEW_REQUIRED" };
			yield* writeRecord(world, [...marked, other]);
			yield* git(world, ["reset", "-q", "--hard", localCommit]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			yield* amendAll(world);
			const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")))) ?? "";
			assert.notInclude(answer, " reset ");
			assert.include(answer, "delete okf/local and run okfit bundles settle kb");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("what okf/local holds cannot be read: an update is sent back to it, never told to delete it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* commitAll(world, "my resolution");
			yield* git(world, ["switch", "-q", "main"]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(
				yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						revList: (cwd, range, ...rest) =>
							range.endsWith("..refs/heads/okf/local")
								? Effect.fail(gitFailure(cwd, "rev-list"))
								: real.revList(cwd, range, ...rest),
					})),
				),
			);
			assert.strictEqual(
				strayAnswer(outcome),
				"okf/local holds commits beyond origin/main, which may be the pull request's own change, and the checkout is not on it; return to it with git -C kb switch okf/local, then submit again",
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the amended commit rebased onto a newer followed branch: no reset, which would undo that branch", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nUpstream.") });
			yield* fetchMain(world);
			const fixed = NOTE("\n\nMore.\n\nFixed.");
			yield* world.write("alpha/idea.md", fixed);
			yield* amendAll(world);
			yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "rebase", "-q", "origin/main"]);
			const answer = strayAnswer(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")))) ?? "";
			assert.notInclude(answer, " reset ");
			assert.include(answer, "delete okf/local and run okfit bundles settle kb");
			yield* git(world, ["branch", "saved"]);
			yield* git(world, ["switch", "-q", "main"]);
			yield* git(world, ["branch", "-q", "-D", "okf/local"]);
			yield* settleIn(world, github, "foreground");
			yield* world.write("alpha/idea.md", fixed);
			updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "Fixed.");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/idea.md"]), "Upstream.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a person's commit under a recorded one: no commit to go back to, and the printed way out works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			const resolution = NOTE("\n\nOther.\n\nMore.");
			yield* world.write("alpha/idea.md", resolution);
			const mine = yield* commitAll(world, "my resolution");
			const marked = (yield* readRecord(world)).entries;
			const other = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			addPull(github, 2, "fix-b", other.localCommit);
			pullOf(github, 2).standing = { review: "REVIEW_REQUIRED" };
			yield* writeRecord(world, [...marked, other]);
			yield* world.write("alpha/third.md", NOTE("\n\nThird."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.deepStrictEqual(outcome._tag === "Refused" && [outcome.code, outcome.message], [
				"checkout-moved",
				longWay(TO_SETTLE, [mine], [], wholeChange(yield* pushedCommit(world))),
			]);
			yield* git(world, ["branch", "mine"]);
			yield* git(world, ["switch", "-q", "main"]);
			yield* git(world, ["branch", "-q", "-D", "okf/local"]);
			yield* settleIn(world, github, "foreground");
			const back = (yield* readRecord(world)).entries.find(({ topic }) => topic === "fix-b");
			assert.strictEqual(back?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
			yield* world.write("alpha/idea.md", resolution);
			updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
		}).pipe(Effect.provide(github.layer));
	});
});
