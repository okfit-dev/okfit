/**
 * @module-tag int
 */

// A move of an older okfit that stopped after its switch leaves unsubmitted edits only in its backup: every foreground
// settle names that file until the edits are back (what this okfit's own stop leaves is put back: runPutBack). And a
// recorded commit the checkout no longer holds is put back.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Option } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import type { InFlightFile } from "../../src/submit/inflight.js";
import { STOPS, assertKilled, killAfterSwitch, killAfterWrite } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	addPull,
	assertChangesHeld,
	localEntry,
	mergePull,
	onlyOutcome,
	readIn,
	readRecord,
	settleIn,
	settledOf,
	stoppedByOlder,
	workingEntry,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

const REVIEW = { review: "REVIEW_REQUIRED" } as const;
const MINE = { "alpha/idea.md": NOTE("\n\nMine.") };

const submitTopic = (world: SettleWorld, topic: string) =>
	Effect.gen(function* () {
		return (yield* submitCheckouts(yield* world.set, optionsFor(topic)))[0];
	});
const git = (world: SettleWorld, ...args: ReadonlyArray<string>) =>
	GitFixture.git(world.checkout, [...args]).pipe(Effect.map((out) => out.trim()));
const textOf = (world: SettleWorld, name: string | undefined) =>
	readFileSync(join(world.checkout, ".git", name ?? ""), "utf8");
const leftoverIn = (world: SettleWorld, github: SettleGitHub) =>
	settleIn(world, github, "foreground").pipe(Effect.map((reports) => settledOf(reports).leftover));

/** fix-a merged (pull request 1), its local commit in the checkout, the next settle a Land back to `main`. */
const merged = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const a = yield* localEntry(world, "fix-a", MINE, 1);
		addPull(github, 1, "fix-a", a.localCommit);
		mergePull(github, 1);
		yield* writeRecord(world, [a]);
		yield* upstreamAdds(world, MINE);
	});

/** Stops the run at its first switch, before git moved anything. */
const killBeforeSwitch = <A, E, R>(run: Effect.Effect<A, E, R>) =>
	run.pipe(
		Effect.updateService(Git, (real) => ({
			...real,
			checkoutExpecting: () => Effect.die("okfit-test: the run was killed here"),
		})),
	);

layer(submitPlatform)("settleCheckouts: a backup whose move stopped", (it) => {
	it.effect(
		"an older okfit's Land killed after its switch: named by every later settle until the edits are back",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* merged(world, github);
				yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
				yield* world.write("beta/new.md", NOTE("\n\nUntracked."));
				yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
				assert.notInclude(readIn(world, "beta/idea.md") ?? "", "Unsubmitted.", "control: the edit is not in the tree");
				yield* stoppedByOlder(world);

				const first = settledOf(yield* settleIn(world, github, "foreground"));
				assert.deepStrictEqual(first.outcomes, [{ _tag: "Landed", topic: "fix-a", pr: 1 }]);
				assert.lengthOf(first.leftover, 1);
				assert.include(textOf(world, first.leftover[0]), "Unsubmitted.");
				const connects = github.counter.connects;
				for (const run of ["second", "third"]) {
					const report = settledOf(yield* settleIn(world, github, "foreground"));
					assert.deepStrictEqual([report.outcomes, report.leftover], [[], first.leftover], run);
				}
				assert.strictEqual(github.counter.connects, connects, "nothing in flight: no token is asked for");
				assert.deepStrictEqual(yield* settleIn(world, github, "remote-only"), [], "only a foreground settle names it");

				yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
				assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
				assert.include(textOf(world, first.leftover[0]), "Unsubmitted.", "okfit never deletes the file");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"a switch that fails in its last step, the files already moved: named by that run, put back by the next",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* merged(world, github);
				yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
				// The kit's own example of a last step that fails: the branch is checked out in another worktree.
				yield* git(world, "worktree", "add", "-q", join(world.dir, "linked"), "main");
				const failed = settledOf(yield* settleIn(world, github, "foreground"));
				assert.strictEqual(failed.outcomes[0]?._tag, "Failed", JSON.stringify(failed));
				assert.notInclude(readIn(world, "beta/idea.md") ?? "", "Unsubmitted.", "control: the files had moved");
				assert.strictEqual(
					yield* world.branch.pipe(Effect.map((name) => name.trim())),
					"okf/local",
					"control: HEAD had not",
				);
				assert.lengthOf(failed.leftover, 1);
				assert.include(textOf(world, failed.leftover[0]), "Unsubmitted.");

				yield* git(world, "worktree", "remove", "--force", join(world.dir, "linked"));
				const landed = settledOf(yield* settleIn(world, github, "foreground"));
				assert.strictEqual(landed.outcomes[0]?._tag, "Landed", JSON.stringify(landed));
				assert.deepStrictEqual([landed.putBack, landed.leftover], [["beta/idea.md"], []]);
				assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nUnsubmitted."));
				assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), [], "nothing in flight, nothing to name");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"an update's re-resolve killed after its switch, the entry marked: put back though settle moves nothing",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const a = yield* localEntry(world, "fix-a", { ...MINE, "beta/idea.md": NOTE("\n\nNew.") }, 1);
				yield* git(world, "push", "-q", world.remote.path, `${a.localCommit}:refs/heads/okf/fix-a`);
				addPull(github, 1, "fix-a", a.localCommit, { status: "DIRTY" });
				yield* writeRecord(world, [a]);
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
				assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "NeedsResolution");
				yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMine."));
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
				yield* assertKilled(submitTopic(world, "fix-a").pipe(killAfterSwitch));
				assert.notInclude(readIn(world, "beta/idea.md") ?? "", "New.", "control: the edit is not in the tree");

				const report = settledOf(yield* settleIn(world, github, "foreground"));
				assert.deepStrictEqual(report.putBack, ["alpha/idea.md", "beta/idea.md"]);
				assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nNew."));
				const both = readIn(world, "alpha/idea.md") ?? "";
				assert.isTrue(/^<{7}/m.test(both) && both.includes("Mine.") && both.includes("Other again."), both);
				assert.deepStrictEqual(report.conflicted, ["alpha/idea.md"]);
				assert.lengthOf(report.saved, 1, "a clash keeps the backup");
				yield* world.write("alpha/idea.md", NOTE("\n\nOther again.\n\nMine."));
				assert.deepStrictEqual(yield* leftoverIn(world, github), [], "named once, by the run that put them back");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a lost deletion is named, though the same lines stand elsewhere in the file", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const rows = (n: number) => NOTE(`\n\n${"| a |\n| b |\n| c |\n".repeat(n)}`);
			yield* upstreamAdds(world, { "beta/idea.md": rows(6) });
			yield* git(world, "pull", "-q", "--ff-only", world.remote.path, "main");
			yield* merged(world, github);
			yield* world.write("beta/idea.md", rows(5));
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			assert.strictEqual(readIn(world, "beta/idea.md"), rows(6), "control: the deletion is lost");
			yield* stoppedByOlder(world);
			yield* settleIn(world, github, "foreground");
			assert.lengthOf(yield* leftoverIn(world, github), 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a run that finished its move: its backup is not named later, removed or kept", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* merged(world, github);
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nTheirs.") });
			yield* world.write("alpha/new.md", NOTE("\n\nUntouched upstream."));
			yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.strictEqual(report.outcomes[0]?._tag, "Landed");
			assert.deepStrictEqual([report.saved.length, report.leftover], [1, []], "control: the conflict kept its patch");
			assert.match(textOf(world, report.saved[0]), /^diff --git /, "the kept file no longer says its move stopped");
			assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a run killed before its switch: the edits never left, so its backup is not named", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", MINE, 1);
			yield* git(world, "push", "-q", world.remote.path, `${a.localCommit}:refs/heads/okf/fix-a`);
			addPull(github, 1, "fix-a", a.localCommit, { status: "DIRTY" });
			yield* writeRecord(world, [a]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
			yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killBeforeSwitch));
			// Nothing to move any more: the pull request waits, so only the check of the working tree can keep it quiet.
			addPull(github, 1, "fix-a", a.localCommit, REVIEW);
			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.deepStrictEqual(report.outcomes, [{ _tag: "Waiting", topic: "fix-a", pr: 1, on: "approval" }]);
			assert.deepStrictEqual(report.leftover, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the saved file applies as it is, and one whose first line is damaged is still named", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* merged(world, github);
			yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			yield* stoppedByOlder(world);
			yield* settleIn(world, github, "foreground");
			const names = yield* leftoverIn(world, github);
			assert.lengthOf(names, 1);
			const file = join(world.checkout, ".git", names[0] ?? "");
			yield* git(world, "apply", file);
			assert.include(readIn(world, "beta/idea.md") ?? "", "Unsubmitted.");
			assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), [], "control: the edit is back");
			writeFileSync(file, readFileSync(file, "utf8").replace("[{", "["));
			assert.deepStrictEqual(yield* leftoverIn(world, github), names);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("submit names no such backup and goes through as before", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* merged(world, github);
			yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			yield* stoppedByOlder(world);
			yield* settleIn(world, github, "foreground");
			const b = yield* localEntry(world, "fix-b", { "alpha/b.md": NOTE("\n\nB.") }, 2);
			addPull(github, 2, "fix-b", b.localCommit, REVIEW);
			yield* writeRecord(world, [b]);
			assert.lengthOf(yield* leftoverIn(world, github), 1, "control: a foreground settle names it");
			yield* world.write("alpha/c.md", NOTE("\n\nC."));
			const outcome = yield* submitTopic(world, "fix-c");
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
			assert.notProperty(outcome, "settled");
		}).pipe(Effect.provide(github.layer));
	});
});

layer(submitPlatform)("settleCheckouts: a recorded commit the checkout no longer holds", (it) => {
	it.effect("okf/local deleted while entries wait: one settle holds every commit again, edits kept", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", MINE, 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit, REVIEW);
			addPull(github, 2, "fix-b", b.localCommit, REVIEW);
			yield* writeRecord(world, [a, b]);
			yield* git(world, "switch", "-q", "main");
			yield* git(world, "branch", "-q", "-D", "okf/local");
			yield* world.write("alpha/new.md", NOTE("\n\nUnsubmitted."));
			const { outcomes, leftover } = settledOf(yield* settleIn(world, github, "foreground"));
			assert.deepStrictEqual(outcomes, [
				{ _tag: "Waiting", topic: "fix-a", pr: 1, on: "approval" },
				{ _tag: "Waiting", topic: "fix-b", pr: 2, on: "approval" },
			]);
			assert.deepStrictEqual(leftover, []);
			assert.strictEqual((yield* world.branch).trim(), "okf/local");
			yield* assertChangesHeld(world);
			assert.include(readIn(world, "alpha/idea.md") ?? "", "Mine.");
			assert.include(readIn(world, "beta/idea.md") ?? "", "Beta.");
			assert.strictEqual(readIn(world, "alpha/new.md"), NOTE("\n\nUnsubmitted."));
			const text = JSON.stringify(yield* readRecord(world));
			yield* settleIn(world, github, "foreground");
			assert.strictEqual(JSON.stringify(yield* readRecord(world)), text, "the next settle rebuilds nothing");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"an update's move finished by this run: the commits it made are not taken for lost, one switch only",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				// The pushed commit, built on the followed branch as okfit pushes one; its edits are working changes again below.
				const fixed = { "alpha/idea.md": NOTE("\n\nMine, fixed.") };
				const a = yield* workingEntry(world, "fix-a", fixed, 1);
				const before = yield* localEntry(world, "fix-a", MINE, 1);
				const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
				yield* world.write("alpha/idea.md", fixed["alpha/idea.md"]);
				addPull(github, 1, "fix-a", Option.getOrThrow(a.pushedCommit), REVIEW);
				addPull(github, 2, "fix-b", b.localCommit, REVIEW);
				yield* writeRecord(world, [a, b], [], [{ topic: "fix-a", commit: before.localCommit }]);
				let switches = 0;
				const { outcomes } = settledOf(
					yield* settleIn(world, github, "foreground").pipe(
						Effect.updateService(Git, (real) => ({
							...real,
							checkoutExpecting: (cwd, ref, expected, options) =>
								Effect.suspend(() => {
									switches++;
									return real.checkoutExpecting(cwd, ref, expected, options);
								}),
						})),
					),
				);
				assert.deepStrictEqual(
					outcomes.map((outcome) => outcome._tag),
					["Waiting", "Waiting"],
					JSON.stringify(outcomes),
				);
				assert.strictEqual(switches, 1);
				assert.notStrictEqual(
					(yield* readRecord(world)).entries[1]?.localCommit,
					b.localCommit,
					"control: b was rebuilt",
				);
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("HEAD on a branch of the user's own: nothing is rebuilt, and the entry waits as before", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", MINE, 1);
			addPull(github, 1, "fix-a", a.localCommit, REVIEW);
			yield* writeRecord(world, [a]);
			yield* git(world, "switch", "-q", "main");
			yield* git(world, "branch", "-q", "-D", "okf/local");
			yield* git(world, "switch", "-q", "-c", "mine");
			assert.deepStrictEqual(settledOf(yield* settleIn(world, github, "foreground")).outcomes, [
				{ _tag: "Waiting", topic: "fix-a", pr: 1, on: "approval" },
			]);
			assert.strictEqual((yield* world.branch).trim(), "mine");
			assert.strictEqual((yield* readRecord(world)).entries[0]?.localCommit, a.localCommit);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a fix's re-resolve killed after its switch: the local commit is put back, and the fix, with markers",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const a = yield* localEntry(world, "fix-a", MINE, 1);
				yield* git(world, "push", "-q", world.remote.path, `${a.localCommit}:refs/heads/okf/fix-a`);
				addPull(github, 1, "fix-a", a.localCommit);
				yield* writeRecord(world, [a]);
				github.failedChecks.set(1, ["ci / test"]);
				yield* settleIn(world, github, "foreground");
				yield* world.write("beta/idea.md", NOTE("\n\nThe fix."));
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nTheirs.") });
				yield* assertKilled(submitTopic(world, "fix-a").pipe(killAfterSwitch));

				const report = settledOf(yield* settleIn(world, github, "foreground"));
				assert.strictEqual(report.outcomes[0]?._tag, "NeedsResolution");
				assert.deepStrictEqual([report.putBack, report.conflicted], [["beta/idea.md"], ["beta/idea.md"]]);
				const fix = readIn(world, "beta/idea.md") ?? "";
				assert.isTrue(fix.includes("The fix.") && fix.includes("Theirs."), fix);
				assert.lengthOf(report.saved, 1);
				assert.include(textOf(world, report.saved[0]), "The fix.");
				yield* assertChangesHeld(world);
				assert.include(readIn(world, "alpha/idea.md") ?? "", "Mine.");
			}).pipe(Effect.provide(github.layer));
		},
	);
});

/** Another clone deletes beta/idea.md on the followed branch: a patch of an edit to it can then never apply. */
const upstreamDeletesBeta = (world: SettleWorld) =>
	Effect.gen(function* () {
		const other = join(world.dir, "deleter");
		yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
		yield* GitFixture.git(other, ["rm", "-q", "beta/idea.md"]);
		yield* GitFixture.git(other, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "delete"]);
		yield* GitFixture.git(other, ["push", "-q", "origin", "HEAD:main"]);
		rmSync(other, { recursive: true, force: true });
	});

/** fix-a's pull request updated, its finishing move still to be made, and an unsubmitted edit to beta/idea.md. */
const unfinished = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const fixed = { "alpha/idea.md": NOTE("\n\nMine, fixed.") };
		const a = yield* workingEntry(world, "fix-a", fixed, 1);
		const before = yield* localEntry(world, "fix-a", MINE, 1);
		yield* world.write("alpha/idea.md", fixed["alpha/idea.md"]);
		yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
		addPull(github, 1, "fix-a", Option.getOrThrow(a.pushedCommit), REVIEW);
		yield* writeRecord(world, [a], [], [{ topic: "fix-a", commit: before.localCommit }]);
		yield* upstreamDeletesBeta(world);
	});

/** Fails the checkout's first index reset, as git itself can. */
const failIndexReset =
	(checkout: string) =>
	<A, E, R>(run: Effect.Effect<A, E, R>) => {
		let failed = false;
		return run.pipe(
			Effect.updateService(Git, (real) => ({
				...real,
				reset: (cwd, options) => {
					if (failed || cwd !== checkout || options?.mode !== "mixed") return real.reset(cwd, options);
					failed = true;
					return Effect.fail(
						GitCommandError.make({ kind: "failed", args: ["reset"], cwd, exitCode: 1, stderr: "fault\n" }),
					);
				},
			})),
		);
	};

layer(submitPlatform)("settleCheckouts: an edit only its backup holds, the move not reported", (it) => {
	it.effect("a finishing move killed after its last record write: the next settle names the backup, once", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* unfinished(world, github);
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterWrite(STOPS.retired)));
			assert.isUndefined(readIn(world, "beta/idea.md"), "control: the edit is not in the tree");
			assert.deepStrictEqual((yield* readRecord(world)).retired, [], "control: the move was recorded");

			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.deepStrictEqual(report.outcomes, [{ _tag: "Waiting", topic: "fix-a", pr: 1, on: "approval" }]);
			assert.deepStrictEqual([report.unapplied, report.saved.length], [["beta/idea.md"], 1]);
			assert.include(textOf(world, report.saved[0]), "Unsubmitted.");
			assert.notInclude(textOf(world, report.saved[0]), "Mine, fixed.", "only the patch that did not apply is kept");
			assert.deepStrictEqual([report.leftover, yield* leftoverIn(world, github)], [[], []]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the same move reported: its backup is saved, says nothing of a stop, and is not named again", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* unfinished(world, github);
			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.deepStrictEqual([report.saved.length, report.leftover], [1, []]);
			assert.deepStrictEqual(report.unapplied, ["beta/idea.md"]);
			assert.match(textOf(world, report.saved[0]), /^diff --git /);
			assert.deepStrictEqual(yield* leftoverIn(world, github), []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a put-back whose index reset fails: that run and the next one name the backup", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", MINE, 1);
			addPull(github, 1, "fix-a", a.localCommit, REVIEW);
			yield* writeRecord(world, [a]);
			yield* git(world, "switch", "-q", "main");
			yield* git(world, "branch", "-q", "-D", "okf/local");
			yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
			yield* upstreamDeletesBeta(world);
			const failed = settledOf(yield* settleIn(world, github, "foreground").pipe(failIndexReset(world.checkout)));
			const [outcome] = failed.outcomes;
			assert.strictEqual(outcome?._tag === "Failed" ? outcome.operation : "", "index-reset", JSON.stringify(failed));
			assert.isUndefined(readIn(world, "beta/idea.md"), "control: the edit is not in the tree");
			assert.lengthOf(failed.leftover, 1);
			assert.include(textOf(world, failed.leftover[0]), "Unsubmitted.");
			const next = settledOf(yield* settleIn(world, github, "foreground"));
			assert.deepStrictEqual(next.outcomes, [{ _tag: "Waiting", topic: "fix-a", pr: 1, on: "approval" }]);
			assert.deepStrictEqual([next.unapplied, next.saved], [["beta/idea.md"], failed.leftover]);
		}).pipe(Effect.provide(github.layer));
	});

	/** fix-a merged, an unsubmitted edit its Land cannot apply again, and another one to submit. */
	const landing = (world: SettleWorld, github: SettleGitHub) =>
		Effect.gen(function* () {
			yield* merged(world, github);
			yield* upstreamDeletesBeta(world);
			yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
			yield* world.write("alpha/c.md", NOTE("\n\nC."));
		});

	it.effect("a submit killed after its settle step moved the checkout: the next settle names the step's backup", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landing(world, github);
			const opened = (now: InFlightFile) => now.entries[0]?.topic === "fix-c";
			yield* assertKilled(submitTopic(world, "fix-c").pipe(killAfterWrite(opened)));
			const names = yield* leftoverIn(world, github);
			assert.lengthOf(names, 1);
			assert.include(textOf(world, names[0]), "Unsubmitted.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a submit that reports its settle step's backup: not named again", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landing(world, github);
			const outcome = yield* submitTopic(world, "fix-c");
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
			assert.lengthOf(outcome?.settled?.saved ?? [], 1);
			assert.match(textOf(world, outcome?.settled?.saved[0]), /^diff --git /);
			addPull(github, 1, "fix-c", (yield* readRecord(world)).entries[0]?.localCommit ?? "", REVIEW);
			assert.deepStrictEqual(yield* leftoverIn(world, github), []);
		}).pipe(Effect.provide(github.layer));
	});

	/** fix-a marked for a failed check, its fix in beta/idea.md. */
	const updating = (world: SettleWorld, github: SettleGitHub) =>
		Effect.gen(function* () {
			const a = yield* localEntry(world, "fix-a", MINE, 1);
			yield* git(world, "push", "-q", world.remote.path, `${a.localCommit}:refs/heads/okf/fix-a`);
			addPull(github, 1, "fix-a", a.localCommit);
			yield* writeRecord(world, [a]);
			github.failedChecks.set(1, ["ci / test"]);
			yield* settleIn(world, github, "foreground");
			yield* world.write("beta/idea.md", NOTE("\n\nThe fix."));
		});
	/** The last write of a Resolve's record: the entry's change is working edits now. */
	const carriedBack = (now: InFlightFile, before: InFlightFile) =>
		now.entries[0]?.localCommit === "" && before.entries[0]?.localCommit !== "";

	it.effect("an update's own move, killed after its last record write or not: the next settle names its backup", () =>
		Effect.gen(function* () {
			for (const killed of [true, false]) {
				const github = fakeGitHub();
				yield* Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* updating(world, github);
					yield* upstreamDeletesBeta(world);
					const run = submitTopic(world, "fix-a");
					if (killed) yield* assertKilled(run.pipe(killAfterWrite(carriedBack)));
					else assert.strictEqual((yield* run)?._tag, "Conflict");
					assert.isUndefined(readIn(world, "beta/idea.md"), "control: the fix is not in the tree");
					// Submit has no field for the backup of its own move, so only the line in the file can tell.
					const report = settledOf(yield* settleIn(world, github, "foreground"));
					const names = killed ? report.saved : report.leftover;
					assert.lengthOf(names, 1, `killed: ${killed}`);
					assert.include(textOf(world, names[0]), "The fix.");
				}).pipe(Effect.provide(github.layer));
			}
		}),
	);

	it.effect("an update whose fix is in the file its own change conflicts in: the next settles name the backup", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* updating(world, github);
			yield* git(world, "checkout", "-q", "--", "beta/idea.md");
			yield* world.write("alpha/idea.md", NOTE("\n\nMine, with the fix."));
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
			const outcome = yield* submitTopic(world, "fix-a");
			assert.strictEqual(outcome?._tag, "Conflict", JSON.stringify(outcome));
			const text = readIn(world, "alpha/idea.md") ?? "";
			assert.include(text, "<<<<<<<", "control: the entry's own change conflicts");
			assert.notInclude(text, "with the fix", "control: the fix is not in the tree");
			const names = yield* leftoverIn(world, github);
			assert.lengthOf(names, 1);
			assert.include(textOf(world, names[0]), "with the fix");
			assert.deepStrictEqual(yield* leftoverIn(world, github), names, "and the one after");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an update whose edits all came back leaves nothing to name", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* updating(world, github);
			assert.strictEqual((yield* submitTopic(world, "fix-a"))?._tag, "Updated");
			github.failedChecks.clear();
			assert.deepStrictEqual(yield* leftoverIn(world, github), []);
		}).pipe(Effect.provide(github.layer));
	});
});
