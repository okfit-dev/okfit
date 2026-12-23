/**
 * @module-tag int
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
// A submit whose topic is that of an entry settle marked needs-resolution updates that entry's pull request instead of
// opening one: the agent's resolution of a conflict, or its fix for a failed check, rebuilt on the followed branch as
// one commit and pushed under settle's lease, the mark cleared and the checkout left holding the change as one local
// commit. Every other answer of the lease is its own outcome, and nothing is pushed.
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { Deferred, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { REASONS } from "../../src/settle/outcome.js";
import type { InFlightEntry } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	checkFailed,
	git,
	gitFailure,
	headAt,
	oneCommitOnMain,
	only,
	remoteGit,
	resolved,
	squashMerged,
	updatedOf,
	withSwitchFailing,
	withSwitchFault,
} from "../utils/resolveWorld.js";
import {
	CONFLICT_EXAMPLE,
	LONG,
	pullOf,
	pushOnBranch,
	readIn,
	readRecord,
	settleIn,
	submittedEntry,
	switchFlakyPlatform,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, seedKnowledge, upstreamAdds } from "../utils/submitWorld.js";

layer(switchFlakyPlatform)("submitCheckouts: updating a marked entry", (it) => {
	it.effect("the conflict route: the resolved files under the same topic update the pull request", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			const resolution = NOTE("\n\nOther.\n\nMore.");
			yield* world.write("alpha/idea.md", resolution);
			const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			assert.deepStrictEqual(outcome, {
				_tag: "Updated",
				checkout: "kb",
				pr: 1,
				branch: "okf/fix-a",
				paths: ["alpha/idea.md"],
				checkoutMoved: true,
			});
			yield* oneCommitOnMain(world, "okf/fix-a");
			assert.strictEqual(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), resolution.trimEnd());
			assert.strictEqual(github.pulls.pulls.size, 1, "the same pull request");
			assert.strictEqual(github.pulls.calls.filter((call) => call === "upsert").length, 1, "never a second upsert");
			assert.deepStrictEqual(github.pulls.autoMerge.at(-1), { number: 1, method: "squash" }, "auto-merge again");
			assert.strictEqual(github.pulls.autoMerge.length, 2);

			const file = yield* readRecord(world);
			assert.lengthOf(file.entries, 1, "never a second entry for the topic");
			const entry = file.entries[0] as InFlightEntry;
			assert.strictEqual(entry.state, "open");
			assert.deepStrictEqual(entry.reason, Option.none());
			assert.deepStrictEqual(entry.conflictPaths, []);
			assert.deepStrictEqual(entry.pushedCommit, Option.some(yield* world.remote.head("okf/fix-a")));
			assert.deepStrictEqual(file.conflicted, []);
			// The checkout holds the change as one local commit on the followed branch, nothing left as working changes.
			assert.strictEqual(yield* world.branch, "okf/local");
			assert.strictEqual(yield* world.localCommits, 1);
			assert.strictEqual(entry.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
			assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "");
			assert.strictEqual(readIn(world, "alpha/idea.md"), resolution);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the check-failed route: the fix and the old change pushed as one commit, one local commit", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* checkFailed(world, github);
			// The caps start over once the agent made a new commit.
			yield* writeRecord(world, [
				{ ...((yield* readRecord(world)).entries[0] as InFlightEntry), repairs: 3, requeues: 3, rejections: 7 },
			]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			assert.isTrue(outcome.checkoutMoved);
			yield* oneCommitOnMain(world, "okf/fix-a");
			const pushed = yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]);
			assert.include(pushed, "More.");
			assert.include(pushed, "Fixed.");

			const after = (yield* readRecord(world)).entries[0] as InFlightEntry;
			assert.strictEqual(after.state, "open");
			assert.deepStrictEqual([after.repairs, after.requeues, after.rejections], [0, 0, 0]);
			// The old local commit is replaced by one new one holding both, right on the followed branch.
			const head = yield* git(world, ["rev-parse", "HEAD"]);
			assert.notStrictEqual(head, entry.localCommit);
			assert.strictEqual(after.localCommit, head);
			assert.strictEqual(
				yield* git(world, ["rev-parse", "HEAD~1"]),
				yield* git(world, ["rev-parse", "refs/remotes/origin/main"]),
			);
			assert.strictEqual(yield* world.localCommits, 1);
			assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("--title on an update: the new commit's subject and the pull request's title; the trailer stays", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			const options = optionsFor("fix-a", { title: "A better title" });
			const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, options)));
			assert.notProperty(outcome, "titleKept");
			assert.strictEqual(yield* remoteGit(world, ["log", "-1", "--format=%s", "okf/fix-a"]), "A better title");
			assert.match(yield* remoteGit(world, ["log", "-1", "--format=%B", "okf/fix-a"]), /\n\nOkfit-Topic: fix-a$/);
			assert.strictEqual(pullOf(github).info.title, "A better title");
			const patch = { title: "A better title" };
			assert.deepStrictEqual(github.pulls.updates, [{ number: 1, patch }], "the title alone, never the body");

			// The lease still knows the branch as okfit's: a second update goes out, with its own title.
			yield* headAt(world, github, "okf/fix-a");
			pullOf(github).standing = {};
			github.failedChecks.set(1, ["ci / test"]);
			yield* settleIn(world, github, "foreground");
			yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
			updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a", { title: "Third title" }))));
			assert.strictEqual(yield* remoteGit(world, ["log", "-1", "--format=%s", "okf/fix-a"]), "Third title");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("GitHub refuses the title: still Updated, recorded and moved, and the outcome says so", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			github.pulls.control.failUpdate = true;
			const outcome = updatedOf(
				only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a", { title: "A better title" }))),
			);
			assert.isTrue(outcome.checkoutMoved);
			assert.isTrue(outcome.titleKept);
			assert.notInclude(JSON.stringify(outcome), "GITHUB-CONTROLLED");
			const file = yield* readRecord(world);
			assert.deepStrictEqual(file.entries[0]?.pushedCommit, Option.some(yield* world.remote.head("okf/fix-a")));
			assert.strictEqual(file.entries[0]?.state, "open");
			assert.deepStrictEqual(file.retired, []);
			assert.strictEqual(pullOf(github).info.title, "Edit for fix-a");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an update that does not validate on the followed branch: Invalid, nothing pushed, no title sent", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* checkFailed(world, github);
			yield* world.write("beta/idea.md", NOTE("\n\nThe fix."));
			yield* upstreamAdds(world, {
				"alpha/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n[lint]\nbroken_links = "error"\n',
				"alpha/other.md": NOTE("\n\nSee [missing](./missing.md)."),
			});
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Invalid", JSON.stringify(outcome));
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), Option.getOrThrow(entry.pushedCommit));
			assert.notInclude(github.pulls.calls, "update", "no title sent when nothing is pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"the followed branch cannot be read after the push: still Updated with its title, the move unfinished",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* checkFailed(world, github);
				yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
				// Auto-merge is asked for again right after the push, so every read of the base from then on is the move's.
				let pushed = false;
				github.pulls.control.onAutoMerge = Effect.sync(() => {
					pushed = true;
				});
				const outcome = updatedOf(
					only(
						yield* submitCheckouts(yield* world.set, optionsFor("fix-a", { title: "A better title" })).pipe(
							Effect.updateService(Git, (real) => ({
								...real,
								revParse: (cwd, ref, ...rest) =>
									pushed && ref === "refs/remotes/origin/main^{commit}"
										? Effect.fail(
												GitCommandError.make({ kind: "failed", args: ["rev-parse"], cwd, exitCode: 128, stderr: "x" }),
											)
										: real.revParse(cwd, ref, ...rest),
							})),
						),
					),
				);
				assert.isTrue(pushed, "control: the fault was armed");
				assert.isFalse(outcome.checkoutMoved);
				assert.strictEqual(pullOf(github).info.title, "A better title");
				assert.deepStrictEqual((yield* readRecord(world)).retired, [{ topic: "fix-a", commit: entry.localCommit }]);
				// The settle the outcome names finishes the move.
				yield* headAt(world, github, "okf/fix-a");
				yield* settleIn(world, github, "foreground");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(file.retired, []);
				assert.strictEqual(file.entries[0]?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
				assert.include(readIn(world, "alpha/idea.md") ?? "", "Fixed.");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"the conflict route, the checkout not moved: the edits stay, no settle moves them, a merge clears them",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* resolved(world, github);
				const resolution = NOTE("\n\nOther.\n\nMore.");
				yield* world.write("alpha/idea.md", resolution);
				const head = yield* git(world, ["rev-parse", "HEAD"]);
				const outcome = updatedOf(
					only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-a")))),
				);
				assert.isFalse(outcome.checkoutMoved);
				assert.isTrue(outcome.editsStay);
				assert.deepStrictEqual((yield* readRecord(world)).retired, [], "control: nothing for a settle to finish from");

				yield* headAt(world, github, "okf/fix-a");
				pullOf(github).standing = {};
				yield* settleIn(world, github, "foreground");
				assert.strictEqual(yield* git(world, ["rev-parse", "HEAD"]), head, "a settle does not finish this move");
				assert.strictEqual(readIn(world, "alpha/idea.md"), resolution);

				yield* squashMerged(world, github, { "alpha/idea.md": resolution });
				const report = (yield* settleIn(world, github, "foreground"))[0];
				assert.strictEqual(report?._tag === "Settled" ? report.outcomes[0]?._tag : undefined, "Landed");
				assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "", "the settle after the merge clears them");
				assert.strictEqual(readIn(world, "alpha/idea.md"), resolution);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("the conflict route, the followed branch unreadable after the push: the edits stay", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			let pushed = false;
			github.pulls.control.onAutoMerge = Effect.sync(() => {
				pushed = true;
			});
			const outcome = updatedOf(
				only(
					yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(
						Effect.updateService(Git, (real) => ({
							...real,
							revParse: (cwd, ref, ...rest) =>
								pushed && ref === "refs/remotes/origin/main^{commit}"
									? Effect.fail(gitFailure(cwd, "rev-parse"))
									: real.revParse(cwd, ref, ...rest),
						})),
					),
				),
			);
			assert.isTrue(pushed, "control: the fault was armed");
			assert.isFalse(outcome.checkoutMoved);
			assert.isTrue(outcome.editsStay);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the conflict route stopped after its switch: the next settle does finish it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			const fault = withSwitchFault(1, "after");
			const outcome = updatedOf(only(yield* fault(submitCheckouts(yield* world.set, optionsFor("fix-a")))));
			assert.isFalse(outcome.checkoutMoved);
			assert.notProperty(outcome, "editsStay");
			yield* headAt(world, github, "okf/fix-a");
			pullOf(github).standing = {};
			yield* settleIn(world, github, "foreground");
			const file = yield* readRecord(world);
			assert.strictEqual(file.entries[0]?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the title is asked for only after the record is written and the checkout has moved", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const asked = yield* Deferred.make<void>();
			github.pulls.control.onUpdate = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never));
			const fiber = yield* Effect.forkChild(submitCheckouts(yield* world.set, optionsFor("fix-a")));
			yield* Deferred.await(asked);
			// A run killed here has nothing left to finish.
			const file = yield* readRecord(world);
			assert.strictEqual(file.entries[0]?.state, "open");
			assert.deepStrictEqual(file.retired, []);
			assert.strictEqual(file.entries[0]?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
			yield* TestClock.adjust("10 seconds");
			assert.isTrue(updatedOf(only(yield* Fiber.join(fiber))).titleKept);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the baseline: a document showing a conflict example, resolved by the agent, is clear and updates", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE }) });
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "Mine eleven." }));
			yield* submittedEntry(world, github, "fix-a", "\n\nMore.");
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE, 11: "Theirs eleven." }) });
			pullOf(github).standing = { status: "DIRTY" };
			yield* settleIn(world, github, "foreground");
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, [{ path: "alpha/long.md", baseline: 2 }]);
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "Both eleven." }));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, []);
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/long.md"]), "Both eleven.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the baseline: a conflict example the change itself adds does not hold its resolution back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "Mine eleven." }));
			yield* submittedEntry(world, github, "fix-a", "\n\nMore.");
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 11: "Theirs eleven." }) });
			pullOf(github).standing = { status: "DIRTY" };
			yield* settleIn(world, github, "foreground");
			// Unresolved: settle's own two lines are over the baseline.
			const refused = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(refused._tag === "Refused" ? refused.code : refused._tag, "unresolved-conflict");
			assert.strictEqual(
				refused._tag === "Refused" ? refused.message : "",
				"alpha/long.md holds more conflict marker lines (starting <<<<<<< or >>>>>>>) than okfit counted as the file's own; resolve the conflict settle wrote there, or, if it is resolved and those lines are an example, reword the example, then submit again",
			);
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "Both eleven." }));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/long.md"]), "Both eleven.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the baseline: an example in an edit that never landed does not let settle's markers through", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			yield* world.write("alpha/long.md", LONG({ 11: "Mine eleven." }));
			yield* submittedEntry(world, github, "fix-a", "\n\nMore.");
			// Not submitted: settle cannot apply it to the file it leaves conflicted, so only its backup has the example.
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "Mine eleven." }));
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 11: "Theirs eleven." }) });
			pullOf(github).standing = { status: "DIRTY" };
			yield* settleIn(world, github, "foreground");
			assert.match(readIn(world, "alpha/long.md") ?? "", /^<{7}/m, "control: settle's markers are in the file");
			const before = yield* world.remote.head("okf/fix-a");
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag === "Refused" ? outcome.code : outcome._tag, "unresolved-conflict");
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the baseline: an example both sides added does not let settle's markers through", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE }) });
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 6: CONFLICT_EXAMPLE, 11: "Mine eleven." }));
			yield* submittedEntry(world, github, "fix-a", "\n\nMore.");
			// The followed branch added the same example and removed the other one.
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 6: CONFLICT_EXAMPLE, 11: "Theirs eleven." }) });
			pullOf(github).standing = { status: "DIRTY" };
			yield* settleIn(world, github, "foreground");
			const before = yield* world.remote.head("okf/fix-a");
			const refused = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(refused._tag === "Refused" ? refused.code : refused._tag, "unresolved-conflict");
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
			yield* world.write("alpha/long.md", LONG({ 6: CONFLICT_EXAMPLE, 11: "Both eleven." }));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the base moved again: Conflict, nothing pushed; the checkout resolved onto the new base again", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			const before = yield* world.remote.head("okf/fix-a");
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.deepStrictEqual(outcome, { _tag: "Conflict", checkout: "kb", paths: ["alpha/idea.md"] });
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
			assert.notInclude(github.pulls.calls, "update", "no title sent when nothing is pushed");
			// The agent's resolution is carried onto the new base, clashing where the base moved: markers again, listed.
			const text = readIn(world, "alpha/idea.md") ?? "";
			assert.match(text, /^<{7}/m);
			assert.include(text, "Other again.");
			assert.include(text, "More.");
			const file = yield* readRecord(world);
			assert.strictEqual(file.entries[0]?.state, "needs-resolution");
			assert.deepStrictEqual(file.entries[0]?.reason, Option.some(REASONS.conflict));
			assert.deepStrictEqual(
				file.conflicted.map((item) => item.path),
				["alpha/idea.md"],
			);
			assert.strictEqual(
				yield* git(world, ["rev-parse", "HEAD"]),
				yield* git(world, ["rev-parse", "refs/remotes/origin/main"]),
			);
			// The resolution the agent wrote stays saved under the git directory.
			const saved = readdirSync(join(world.checkout, ".git", "okfit-settle"));
			assert.isTrue(
				saved.some((name) => name.startsWith("unsubmitted-")),
				JSON.stringify(saved),
			);

			yield* world.write("alpha/idea.md", NOTE("\n\nOther again.\n\nMore."));
			const again = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(again._tag, "Updated", JSON.stringify(again));
			yield* oneCommitOnMain(world, "okf/fix-a");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a person's commit on the branch: Refused foreign-commit, nothing pushed, the mark kept", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			const person = yield* pushOnBranch(world, "okf/fix-a", { "alpha/other.md": NOTE("\n\nTheirs.") });
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "foreign-commit");
				assert.strictEqual(
					outcome.message,
					"the pull request's branch holds a commit okfit did not push, so okfit will not update it; fix the pull request by hand, or drop the entry with okfit bundles settle kb --drop fix-a",
				);
			}
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), person, "nothing pushed");
			assert.notInclude(github.pulls.calls, "update", "no title sent when nothing is pushed");
			assert.strictEqual((yield* readRecord(world)).entries[0]?.state, "needs-resolution");
			assert.include(readIn(world, "alpha/idea.md") ?? "", "Fixed.", "the fix is still a working change");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the pull request in the merge queue at the lease: Refused in-merge-queue, nothing pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			const before = yield* world.remote.head("okf/fix-a");
			// The settle step's read and submit's own see it out of the queue; the lease's re-read finds it queued.
			github.pulls.control.mergeStates.set(1, [{}, {}, { queue: "QUEUED" }]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "in-merge-queue");
				assert.strictEqual(
					outcome.message,
					"the pull request is in the merge queue, so okfit will not push to it; nothing was pushed, so submit again once it leaves the queue",
				);
			}
			assert.deepStrictEqual(github.pulls.control.mergeStates.get(1), [], "the lease read it");
			assert.notInclude(github.pulls.calls, "update", "no title sent when nothing is pushed");
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the branch gone from the remote: Refused pull-request-not-open, nothing pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			yield* remoteGit(world, ["branch", "-D", "okf/fix-a"]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "pull-request-not-open");
				assert.strictEqual(
					outcome.message,
					"the pull request was merged or closed, or its branch deleted, since settle read it; nothing was pushed, so submit again for settle to land or withdraw it",
				);
			}
			assert.deepStrictEqual(yield* world.remoteHeads, ["main"], "nothing pushed");
			assert.notInclude(github.pulls.calls, "update", "no title sent when nothing is pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a marked entry naming a branch okfit does not name for its topic is never pushed to", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* checkFailed(world, github);
			const marked = (yield* readRecord(world)).entries[0] as InFlightEntry;
			yield* writeRecord(world, [{ ...marked, branch: "main" }]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const main = yield* world.remote.head("main");
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.notStrictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			assert.notStrictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.strictEqual(yield* world.remote.head("main"), main, "main never pushed to");
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), entry.pushedCommit.pipe(Option.getOrThrow));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an open entry with a reason is no mark: a same-topic submit is Held as released, nothing pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* submittedEntry(world, github);
			yield* writeRecord(world, [{ ...entry, reason: Option.some(REASONS.alreadyOnBase) }]);
			const before = yield* world.remote.head("okf/fix-a");
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nAnd more."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.deepStrictEqual(outcome, { _tag: "Held", checkout: "kb", behind: 1 });
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before);
			assert.isFalse(existsSync(join(world.checkout, ".git", "okfit-settle")), "nothing moved");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("their version taken, a clean checkout: AlreadyOpen names the topic to drop, and the drop works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			const before = yield* world.remote.head("okf/fix-a");
			yield* world.write("alpha/idea.md", NOTE("\n\nOther."));
			assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "", "control: nothing left to submit");
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a", { title: "New" })));
			assert.deepStrictEqual(outcome, { _tag: "AlreadyOpen", checkout: "kb", pr: 1, dropTopic: "fix-a" });
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before);
			assert.strictEqual(pullOf(github).info.title, "Edit for fix-a", "no title without a push");

			yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
			assert.strictEqual(pullOf(github).info.state, "open");
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			assert.strictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))._tag, "Submitted");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"an edit only a reported backup holds: the settle names no backup again, and the patch outlives the drop",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* submittedEntry(world, github);
				yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nNever submitted."));
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
				pullOf(github).standing = { status: "DIRTY" };
				const first = (yield* settleIn(world, github, "foreground"))[0];
				const saved = first?._tag === "Settled" ? first.saved : [];
				assert.lengthOf(saved, 1, JSON.stringify(first));
				assert.match(saved[0] ?? "", /^okfit-settle\/unsubmitted-/);
				const backup = () => readFileSync(join(world.checkout, ".git", saved[0] ?? ""), "utf8");

				yield* world.write("alpha/idea.md", NOTE("\n\nOther."));
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.deepStrictEqual(outcome, { _tag: "AlreadyOpen", checkout: "kb", pr: 1, dropTopic: "fix-a" });

				// The way out a submit prints: the settle says why the entry waits, but the backup was reported once already, so
				// the printed text must send the user to the directory itself.
				const again = (yield* settleIn(world, github, "foreground", { names: ["kb"] }))[0];
				if (again?._tag !== "Settled") throw new Error(JSON.stringify(again));
				assert.strictEqual(again.outcomes[0]?._tag, "NeedsResolution");
				assert.deepStrictEqual([again.saved, again.unapplied, again.leftover], [[], [], []]);
				assert.include(backup(), "Never submitted.");

				yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
				assert.deepStrictEqual((yield* readRecord(world)).entries, []);
				assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "Never submitted.");
				assert.include(backup(), "Never submitted.", "the only copy of the edit is still there");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("the followed branch took the resolution meanwhile: NothingToSubmit names the topic to drop", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolved(world, github);
			const resolution = NOTE("\n\nOther.\n\nMore.");
			yield* world.write("alpha/idea.md", resolution);
			yield* upstreamAdds(world, { "alpha/idea.md": resolution });
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.deepStrictEqual(outcome, {
				_tag: "NothingToSubmit",
				checkout: "kb",
				notCarried: [],
				alreadyOn: Option.some({ branch: "main", paths: ["alpha/idea.md"] }),
				dropTopic: "fix-a",
			});
			assert.strictEqual((yield* readRecord(world)).entries[0]?.state, "needs-resolution", "still marked");
			assert.notInclude(github.pulls.calls, "update", "no title sent when nothing is pushed");

			yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			assert.deepStrictEqual((yield* readRecord(world)).entries, [], "the drop works");
			assert.strictEqual(readIn(world, "alpha/idea.md"), resolution);
			assert.strictEqual(pullOf(github).info.state, "open");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an open entry that is not marked: AlreadyOpen as before, no drop named", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			assert.deepStrictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))), {
				_tag: "AlreadyOpen",
				checkout: "kb",
				pr: 1,
			});
		}).pipe(Effect.provide(github.layer));
	});
});
