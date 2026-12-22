/**
 * @module-tag int
 */

// A submit whose topic is that of an entry settle marked needs-resolution updates that entry's pull request instead of
// opening one: the agent's resolution of a conflict, or its fix for a failed check, rebuilt on the followed branch as
// one commit and pushed under settle's lease, the mark cleared and the checkout left holding the change as one local
// commit. Every other answer of the lease is its own outcome, and nothing is pushed.
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { PullRequestInfo } from "@effected/github";
import { Deferred, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import type { SettleOutcome } from "../../src/settle/index.js";
import { REASONS, settleNext } from "../../src/settle/outcome.js";
import type { InFlightEntry, SubmitOutcome } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	CONFLICT_EXAMPLE,
	LONG,
	addPull,
	assertChangesHeld,
	closePull,
	fetchMain,
	localEntry,
	mergePull,
	pullOf,
	pushOnBranch,
	readIn,
	readRecord,
	recordText,
	settleIn,
	submittedEntry,
	switchFails,
	switchFlakyPlatform,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, seedKnowledge, upstreamAdds } from "../utils/submitWorld.js";

const only = (outcomes: ReadonlyArray<SubmitOutcome>): SubmitOutcome => {
	assert.strictEqual(outcomes.length, 1, JSON.stringify(outcomes));
	return outcomes[0] as SubmitOutcome;
};

const git = (world: SettleWorld, args: ReadonlyArray<string>) =>
	GitFixture.git(world.checkout, [...args]).pipe(Effect.map((out) => out.trim()));
const remoteGit = (world: SettleWorld, args: ReadonlyArray<string>) =>
	GitFixture.git(world.remote.path, [...args]).pipe(Effect.map((out) => out.trim()));

/** The world after a real conflict settle resolved into the checkout: the entry marked, its file holding markers. */
const resolved = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* submittedEntry(world, github);
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
		pullOf(github).standing = { status: "DIRTY" };
		const reports = yield* settleIn(world, github, "foreground");
		const outcome = reports[0]?._tag === "Settled" ? reports[0].outcomes[0] : undefined;
		assert.strictEqual(outcome?._tag, "NeedsResolution", JSON.stringify(reports));
		assert.match(readIn(world, "alpha/idea.md") ?? "", /^<{7}/m);
	});

/** The world after a failed required check settle marked: the entry's local commit still in the checkout. */
const checkFailed = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const entry = yield* submittedEntry(world, github);
		github.failedChecks.set(1, ["ci / test"]);
		yield* settleIn(world, github, "foreground");
		const marked = (yield* readRecord(world)).entries[0];
		assert.strictEqual(marked?.state, "needs-resolution");
		assert.deepStrictEqual(marked?.reason, Option.some(REASONS.checkFailed));
		return { ...entry, localCommit: marked?.localCommit ?? "" };
	});

/** The remote branch is exactly one commit on the remote's `main`. */
const oneCommitOnMain = (world: SettleWorld, branch: string) =>
	Effect.gen(function* () {
		assert.strictEqual(yield* remoteGit(world, ["rev-list", "--count", `main..${branch}`]), "1");
		assert.strictEqual(
			yield* remoteGit(world, ["rev-parse", `${branch}^1`]),
			yield* remoteGit(world, ["rev-parse", "main"]),
		);
	});

const updatedOf = (outcome: SubmitOutcome) => {
	if (outcome._tag !== "Updated") throw new Error(`not Updated: ${JSON.stringify(outcome)}`);
	return outcome;
};

/** Runs `effect` with the checkout's forced switch made to fail (the first `times` ones), then turns the fault off. */
const withSwitchFailing = <A, E, R>(effect: Effect.Effect<A, E, R>, times = Number.POSITIVE_INFINITY) =>
	Effect.sync(() => {
		switchFails.on = true;
		switchFails.times = times;
	}).pipe(
		Effect.andThen(effect),
		Effect.ensuring(
			Effect.sync(() => {
				switchFails.on = false;
				switchFails.times = Number.POSITIVE_INFINITY;
			}),
		),
	);

/** Points pull request `n` of the fake at the remote branch's head, as GitHub does after a push. */
const headAt = (world: SettleWorld, github: SettleGitHub, branch: string, n = 1) =>
	Effect.gen(function* () {
		const p = pullOf(github, n);
		p.info = PullRequestInfo.make({ ...p.info, headSha: yield* world.remote.head(branch) });
	});

/**
 * The check-failed route's first update with the checkout move made to fail: the push happened, the checkout still
 * holds the old local commit (now retired in the record) and the fix as a working edit.
 */
const failedMove = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const entry = yield* checkFailed(world, github);
		yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFix one."));
		const outcome = updatedOf(only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-a")))));
		assert.isFalse(outcome.checkoutMoved);
		const file = yield* readRecord(world);
		assert.strictEqual(file.entries[0]?.localCommit, "");
		assert.deepStrictEqual(file.retired, [{ topic: "fix-a", commit: entry.localCommit }]);
		assert.strictEqual(yield* git(world, ["rev-parse", "HEAD"]), entry.localCommit, "the checkout did not move");
		return entry;
	});

/**
 * fix-a (check-failed, `alpha/idea.md`) and fix-b (open, `beta/idea.md`, PR #2) in flight; fix-a's update pushes fix one
 * in the new file `alpha/other.md` and its checkout move fails, so the record holds a retired commit.
 */
const twoInFlightFailedMove = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* submittedEntry(world, github);
		pullOf(github).standing = { review: "REVIEW_REQUIRED" };
		yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
		assert.strictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))._tag, "Submitted");
		yield* headAt(world, github, "okf/fix-b", 2);
		github.failedChecks.set(1, ["ci / test"]);
		yield* settleIn(world, github, "foreground");
		yield* world.write("alpha/other.md", NOTE("\n\nFix one."));
		const first = updatedOf(only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-a")))));
		assert.isFalse(first.checkoutMoved);
		assert.lengthOf((yield* readRecord(world)).retired, 1);
		yield* headAt(world, github, "okf/fix-a");
	});

const gitFailure = (cwd: string, arg: string) =>
	GitCommandError.make({ kind: "failed", args: [arg], cwd, exitCode: 1, stderr: "made to fail" });

type Fault = <A, E, R>(run: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R | Git>;

/** Runs `run` with its `nth` checkout switch (from 1) failing: before git moves anything, or in its last step. */
const withSwitchFault =
	(nth: number, when: "before" | "after"): Fault =>
	(run) =>
		Effect.suspend(() => {
			let count = 0;
			return run.pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					checkoutExpecting: (cwd, ref, expected, options) =>
						Effect.suspend(() => {
							const move = real.checkoutExpecting(cwd, ref, expected, options);
							if (++count !== nth) return move;
							const fault = Effect.fail(gitFailure(cwd, "checkout"));
							return when === "before" ? fault : move.pipe(Effect.andThen(fault));
						}),
				})),
			);
		});

const STOPPED_MOVE =
	"the change still conflicts with the followed branch, and okfit stopped while it moved the checkout onto it, so the files there may have changed; nothing was pushed; run okfit bundles settle kb, which names any backup holding edits the checkout lacks, and bring back what is missing before you submit again";

/** What a way out adds when okfit has no local commit of the entry, `pushed` being what its pull request holds. */
const wholeChange = (pushed: string): string =>
	` make sure the files then hold the pull request's whole change: okfit has no local commit of it, so an update replaces it with what they hold (git -C kb show ${pushed.slice(0, 12)} prints it, git -C kb cherry-pick -n ${pushed.slice(0, 12)} brings back what they lack),`;

/** An update refused over the one commit `stray`, `tip` being where the checkout can go back to, `back` what follows it. */
const strayRefusal = (stray: string, tip: string, back = ""): string =>
	`HEAD holds commits okfit did not record (${stray.slice(0, 12)}), so okfit will not update the pull request: the change it was opened for could be lost; keep them on a branch of your own first (git -C kb branch <name>), take them back as working edits with git -C kb reset ${tip.slice(0, 12)}, which leaves the files as they are,${back} then submit again`;

/** An update refused over `strays`, the newest first, with no commit to go back to and tracked changes not committed. */
const commitFirst = (strays: ReadonlyArray<string>): string =>
	`HEAD holds commits okfit did not record (${short(strays)}), so okfit will not update the pull request: the change it was opened for could be lost; the checkout also has changes that are not committed, and the way back can undo some of them without a word, such as a file you deleted; commit them in a commit of their own first (git -C kb add -u, then git -C kb commit), then submit again, which says how to keep your commits`;

/** An update refused while `HEAD` lost the commit `recorded`, holds none of the user's and changes are not committed. */
const lostCommitFirst = (recorded: string, branchOff = ""): string =>
	`HEAD no longer holds the local commit of a change still in flight (${short([recorded])}), so okfit will not update the pull request; the checkout also has changes that are not committed, and the way back can undo some of them without a word, such as a file you deleted; commit them in a commit of their own first (${branchOff}git -C kb add -A, then git -C kb commit), then submit again, which says how to keep your commits`;

/** Follows {@link commitFirst} with the commands it prints. The new commit's id. */
const commitTracked = (world: SettleWorld) =>
	Effect.gen(function* () {
		yield* git(world, ["add", "-u"]);
		yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "the rest"]);
		return yield* git(world, ["rev-parse", "HEAD"]);
	});

/** An update refused off okf/local, which holds the one commit `stray`. */
const awayRefusal = (stray: string): string =>
	`okf/local holds commits okfit did not record (${stray.slice(0, 12)}) and the checkout is not on it, so okfit will not update the pull request: they may be the change it was opened for; return to okf/local with git -C kb switch okf/local, then submit again, which says how to keep them`;

const AND_RETURN = " return to okf/local with git -C kb switch okf/local, which keeps them,";

/** The commits that make an update refused, as the answer to a submit names them, whether or not there are edits. */
const strayAnswer = (outcome: SubmitOutcome): string | undefined =>
	outcome._tag === "AlreadyOpen" ? outcome.unrecorded : outcome._tag === "Refused" ? outcome.message : undefined;

const commitAll = (world: SettleWorld, message: string) =>
	Effect.gen(function* () {
		yield* git(world, ["add", "-A"]);
		yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message]);
		return yield* git(world, ["rev-parse", "HEAD"]);
	});

/**
 * Amends the checkout's last commit with every change. The new commit's id. Its author's time is set apart from the
 * committer's, as a real amend's is: within one second of the commit the two would be the same.
 */
const amendAll = (world: SettleWorld) =>
	Effect.gen(function* () {
		yield* git(world, ["add", "-A"]);
		const amend = ["commit", "-q", "--amend", "--no-edit", "--date=2001-02-03T04:05:06Z"];
		yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", ...amend]);
		return yield* git(world, ["rev-parse", "HEAD"]);
	});

const short = (commits: ReadonlyArray<string>): string => commits.map((commit) => commit.slice(0, 12)).join(", ");

/** What the longer way out says of a part the user took out of the commit `recorded`, which `HEAD` at `head` lost. */
const takenOut = (recorded: string, head: string): string =>
	` if you took something out of okfit's own commit of a change in flight, as an amend can, take that out again by hand, since bringing your commits back does not (git -C kb diff ${recorded.slice(0, 12)} ${head.slice(0, 12)} shows it; what your commits never had, such as a later fix, shows there as taken out too and must stay),`;

/**
 * An update refused with no commit to go back to: `mine` the user's commits, the oldest first, `older` those okfit made
 * before, `way` what follows saving them on a branch, and `rest` what is said last.
 */
const longWay = (way: string, mine: ReadonlyArray<string>, older: ReadonlyArray<string>, rest: string): string =>
	`HEAD holds commits okfit did not record (${short([...[...mine].reverse(), ...older])}), so okfit will not update the pull request: the change it was opened for could be lost; keep them on a branch of your own first (git -C kb branch <name>), ${way}, then${
		mine.length === 0
			? ""
			: ` bring back what your commits change (${short(mine)}), one at a time and the oldest first, with git -C kb cherry-pick -n <commit>, and where it reports a conflict keep both changes in the file and git -C kb add it (do not copy whole files from your branch: those here may hold later fixes),`
	}${
		older.length === 0
			? ""
			: ` leave out what is an earlier version okfit made of a change in flight (${short(older)}), unless you amended it,`
	}${rest} submit again`;

const TO_LOCAL = "return to okf/local with git -C kb switch okf/local";
const TO_SETTLE =
	"switch to the followed branch, delete okf/local and run okfit bundles settle kb, which puts back the changes still in flight or says what to drop first";

/** Follows {@link TO_SETTLE}. */
const throughSettle = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* git(world, ["switch", "-q", "main"]);
		yield* git(world, ["branch", "-q", "-D", "okf/local"]);
		yield* settleIn(world, github, "foreground");
	});

/** The pull request's commit as the record names it. */
const pushedCommit = (world: SettleWorld) =>
	readRecord(world).pipe(Effect.map((file) => Option.getOrThrow(file.entries[0]?.pushedCommit ?? Option.none())));

/**
 * Follows the printed `answer`: every commit it says to bring back, in its order and with its command. Where git reports
 * a conflict, `clash` names the file and the text that keeps both changes; without one a conflict fails the test.
 */
const bringBack = (world: SettleWorld, answer: string | undefined, clash?: readonly [path: string, both: string]) =>
	Effect.gen(function* () {
		const named = /bring back what your commits change \(([^)]*)\)/.exec(answer ?? "")?.[1];
		assert.isDefined(named, answer);
		let clashes = 0;
		for (const commit of (named ?? "").split(", ")) {
			const picked = yield* git(world, ["cherry-pick", "-n", commit]).pipe(Effect.option);
			if (Option.isSome(picked)) continue;
			clashes++;
			assert.strictEqual(
				yield* git(world, ["diff", "--name-only", "--diff-filter=U"]),
				clash?.[0],
				"a visible conflict",
			);
			yield* world.write(clash?.[0] ?? "", clash?.[1] ?? "");
			yield* git(world, ["add", clash?.[0] ?? ""]);
		}
		assert.strictEqual(clashes, clash === undefined ? 0 : 1);
	});

/** Follows the printed diff of `answer`: it shows the file `path` as deleted, and that file is deleted again. */
const takeOut = (world: SettleWorld, answer: string | undefined, path: string) =>
	Effect.gen(function* () {
		const [, from = "", to = ""] = /\(git -C kb diff ([0-9a-f]{12}) ([0-9a-f]{12}) shows it/.exec(answer ?? "") ?? [];
		assert.include(yield* git(world, ["diff", from, to]), `diff --git a/${path} b/${path}\ndeleted file`);
		yield* git(world, ["rm", "-q", "-f", path]);
	});

/** The pull request's branch holds every one of `texts`, by path. */
const pushedHolds = (world: SettleWorld, texts: ReadonlyArray<readonly [path: string, text: string]>) =>
	Effect.gen(function* () {
		for (const [path, text] of texts) {
			assert.include(yield* remoteGit(world, ["show", `okf/fix-a:${path}`]), text, path);
		}
	});

/** Every one of the user's `commits` is on a branch. */
const onABranch = (world: SettleWorld, commits: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		for (const commit of commits) {
			assert.notStrictEqual(yield* git(world, ["branch", "--contains", commit]), "", `${commit} is on no branch`);
		}
	});

/** The required check fails again on what an update pushed: settle marks the entry, whose local commit is new. */
const failsAgain = (world: SettleWorld, github: SettleGitHub, before: string) =>
	Effect.gen(function* () {
		yield* headAt(world, github, "okf/fix-a");
		yield* settleIn(world, github, "foreground");
		const marked = (yield* readRecord(world)).entries[0];
		assert.strictEqual(marked?.state, "needs-resolution");
		assert.notStrictEqual(marked?.localCommit, before);
		assert.notStrictEqual(marked?.localCommit, "");
		return marked?.localCommit ?? "";
	});

/** Merges pull request #1 on the remote as GitHub's squash does: the branch's tree as one commit on `main`. */
const squashMerged = (world: SettleWorld, github: SettleGitHub, files: Readonly<Record<string, string>>) =>
	Effect.gen(function* () {
		yield* upstreamAdds(world, files);
		mergePull(github);
	});

const FAULTS: ReadonlyArray<readonly [label: string, fault: Fault]> = [
	["the switch fails in its last step", withSwitchFault(1, "after")],
	[
		"the index reset fails",
		(run) =>
			run.pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					reset: (cwd, options) =>
						cwd.endsWith("/kb") && options?.mode === "mixed"
							? Effect.fail(gitFailure(cwd, "reset"))
							: real.reset(cwd, options),
				})),
			),
	],
];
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
	it.effect(
		"probe A: a failed move after the push, then a second fix: the push still holds the original change",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* failedMove(world, github);
				yield* headAt(world, github, "okf/fix-a");
				// The check fails again on the pushed commit; the agent adds a second fix. The submit's settle step first
				// finishes the move the first update could not make, then the update goes out from the local commit it made.
				yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
				const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.isTrue(outcome.checkoutMoved);
				yield* oneCommitOnMain(world, "okf/fix-a");
				const idea = yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]);
				assert.include(idea, "More.", "the change the pull request was opened for");
				assert.include(idea, "Fix one.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/third.md"]), "Fix two.");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(file.retired, [], "the rebuilt HEAD no longer holds the retired commit");
				yield* assertChangesHeld(world);
				assert.strictEqual(file.entries[0]?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
				assert.strictEqual(yield* world.localCommits, 1);
				assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("probe B: a record that says the change is in the working tree while HEAD holds a commit refuses", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			const marked = (yield* readRecord(world)).entries[0] as InFlightEntry;
			yield* writeRecord(world, [{ ...marked, localCommit: "" }]);
			const before = yield* world.remote.head("okf/fix-a");
			yield* world.write("alpha/other.md", NOTE("\n\nA fix."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.deepStrictEqual(outcome, {
				_tag: "Refused",
				checkout: "kb",
				code: "checkout-moved",
				message: strayRefusal(
					yield* git(world, ["rev-parse", "HEAD"]),
					yield* git(world, ["merge-base", "HEAD", "refs/remotes/origin/main"]),
					wholeChange(yield* pushedCommit(world)),
				),
			});
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("--check with an unfinished update move is refused as unsettled, and writes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* failedMove(world, github);
			assert.lengthOf((yield* readRecord(world)).retired, 1);
			const before = recordText(world);
			const head = yield* git(world, ["rev-parse", "HEAD"]);
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("", { check: true, title: "" })));
			assert.deepStrictEqual(outcome, {
				_tag: "Refused",
				checkout: "kb",
				code: "unsettled",
				message: REASONS.unfinished,
			});
			assert.strictEqual(recordText(world), before, "a --check run writes no record");
			assert.strictEqual(yield* git(world, ["rev-parse", "HEAD"]), head);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a failed move after the push, then the pull request merges: a submit of another topic goes out", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* failedMove(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.\n\nFix one.") });
			mergePull(github);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			const file = yield* readRecord(world);
			assert.deepStrictEqual(
				file.entries.map((entry) => entry.topic),
				["fix-b"],
			);
			assert.deepStrictEqual(file.retired, [], "the Land left the retired commit behind");
			assert.strictEqual(yield* world.localCommits, 1);
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("another entry that no longer carries in the update's rebuild is resolved in the same run", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const first = yield* submittedEntry(world, github);
			pullOf(github).standing = { review: "REVIEW_REQUIRED" };
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			assert.strictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))._tag, "Submitted");
			yield* headAt(world, github, "okf/fix-b", 2);
			github.failedChecks.set(1, ["ci / test"]);
			yield* settleIn(world, github, "foreground");
			assert.strictEqual((yield* readRecord(world)).entries[0]?.state, "needs-resolution");
			// The followed branch moves after the push, clashing with fix-b's change: the rebuild finds it on the new base.
			const step = upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") }).pipe(
				Effect.andThen(fetchMain(world)),
				Effect.asVoid,
			);
			const services = yield* Effect.context<Effect.Services<typeof step>>();
			github.pulls.control.onAutoMerge = step.pipe(Effect.provide(services), Effect.orDie);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const outcome = updatedOf(
				only(
					yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(
						Effect.ensuring(Effect.sync(() => (github.pulls.control.onAutoMerge = undefined))),
					),
				),
			);
			assert.isTrue(outcome.checkoutMoved);
			const file = yield* readRecord(world);
			const [a, b] = file.entries;
			assert.strictEqual(a?.state, "open");
			assert.strictEqual(a?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
			assert.notStrictEqual(a?.localCommit, first.localCommit);
			assert.strictEqual(b?.state, "needs-resolution");
			assert.deepStrictEqual(b?.reason, Option.some(REASONS.notCarried));
			assert.strictEqual(b?.localCommit, "", "its change is a working change again");
			const beta = readIn(world, "beta/idea.md") ?? "";
			assert.match(beta, /^<{7}/m, "carried back with markers");
			assert.include(beta, "Beta mine.");
			assert.deepStrictEqual(
				file.conflicted.map((item) => item.path),
				["beta/idea.md"],
			);
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"the base moved again and the re-resolve cannot move the checkout: Failed, nothing pushed or marked",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* resolved(world, github);
				const before = yield* world.remote.head("okf/fix-a");
				const resolution = NOTE("\n\nOther.\n\nMore.");
				yield* world.write("alpha/idea.md", resolution);
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
				const outcome = only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.deepStrictEqual(outcome, {
					_tag: "Failed",
					checkout: "kb",
					operation: "checkout",
					message:
						"the change still conflicts with the followed branch, and okfit could not move the checkout onto it to show where; nothing was pushed and the checkout was left as it is: submit again",
				});
				assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
				assert.strictEqual(readIn(world, "alpha/idea.md"), resolution, "no markers written");
				const file = yield* readRecord(world);
				assert.strictEqual(file.entries[0]?.state, "needs-resolution");
				assert.deepStrictEqual(file.conflicted, [], "no path listed that holds no markers");
			}).pipe(Effect.provide(github.layer));
		},
	);
	// R2-C1, probe F: another entry lands (or is withdrawn) after an update whose checkout move failed. The foreground
	// settle finishes that move first, so the checkout and the next update keep the change PR #1 was opened for.
	const otherMovesAfterFailedUpdate = (move: "land" | "withdraw") => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);

			if (move === "land") {
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta.") });
				mergePull(github, 2);
			} else closePull(github, 2);
			const reports = yield* settleIn(world, github, "foreground");
			const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
			assert.deepStrictEqual(
				outcomes.map((outcome) => outcome._tag),
				["NeedsResolution", move === "land" ? "Landed" : "Withdrawn"],
				JSON.stringify(reports),
			);
			// The checkout still holds fix-a's change, now as its own local commit, and the retired commit can go.
			assert.include(readIn(world, "alpha/idea.md") ?? "", "More.", "the change PR #1 was opened for");
			const file = yield* readRecord(world);
			assert.deepStrictEqual(
				file.entries.map((entry) => entry.topic),
				["fix-a"],
			);
			assert.strictEqual(file.entries[0]?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
			assert.deepStrictEqual(file.retired, []);
			yield* assertChangesHeld(world);

			// The check fails again; the agent adds a second fix; the update still carries the original change.
			yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
			const second = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			assert.isTrue(second.checkoutMoved);
			yield* oneCommitOnMain(world, "okf/fix-a");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/other.md"]), "Fix one.");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/third.md"]), "Fix two.");
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	};

	for (const [label, fault] of FAULTS) {
		it.effect(
			`the re-resolve stops after its switch (${label}): submit says so, and the settle names the backup`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* resolved(world, github);
					const before = yield* world.remote.head("okf/fix-a");
					yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore, resolved."));
					yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
					const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(fault));
					assert.deepStrictEqual(outcome, {
						_tag: "Failed",
						checkout: "kb",
						operation: "checkout",
						message: STOPPED_MOVE,
					});
					assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
					const reports = yield* settleIn(world, github, "foreground");
					const leftover = reports[0]?._tag === "Settled" ? reports[0].leftover : [];
					const texts = leftover.map((name) => readFileSync(join(world.checkout, ".git", name), "utf8"));
					assert.isTrue(
						texts.some((text) => text.includes("More, resolved.")),
						JSON.stringify(leftover),
					);
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	it.effect(
		"the re-resolve stops after its switch with the fix in a new file, which stays in place: submit still says so",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* checkFailed(world, github);
				yield* world.write("alpha/other.md", NOTE("\n\nA fix."));
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
				const outcome = only(
					yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(withSwitchFault(1, "after")),
				);
				assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.", "control: the checkout moved");
				assert.deepStrictEqual(outcome, {
					_tag: "Failed",
					checkout: "kb",
					operation: "checkout",
					message: STOPPED_MOVE,
				});
				// The settle the message names puts the entry's change back beside the fix.
				yield* settleIn(world, github, "foreground");
				assert.include(readIn(world, "alpha/idea.md") ?? "", "More.");
				assert.strictEqual(readIn(world, "alpha/other.md"), NOTE("\n\nA fix."));
				assert.strictEqual(
					yield* world.remote.head("okf/fix-a"),
					Option.getOrThrow(entry.pushedCommit),
					"nothing pushed",
				);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("the followed branch holds the entry's own commit: refused with the drop, nothing pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* checkFailed(world, github);
			yield* git(world, ["push", "-q", world.remote.path, `${entry.localCommit}:refs/heads/main`]);
			const before = yield* world.remote.head("okf/fix-a");
			yield* world.write("beta/idea.md", NOTE("\n\nA fix."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "checkout-moved");
				assert.strictEqual(
					outcome.message,
					"the followed branch already holds the local commit okfit recorded for this change, so okfit has nothing to update the pull request with; dropping the entry is the user's call: okfit bundles settle kb --drop fix-a, then submit your edits under a new topic",
				);
			}
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before);
			assert.include(readIn(world, "beta/idea.md") ?? "", "A fix.");
			// The way out, followed as printed: the entry goes, the edits stay and go out under a new topic.
			yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
			const next = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(next._tag, "Submitted", JSON.stringify(next));
			assert.include(yield* remoteGit(world, ["show", "okf/fix-b:beta/idea.md"]), "A fix.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"the finishing rebuild works and the Resolve it queues fails: the way out submit prints brings it all back",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				// The base clashes with fix-b, so the finishing rebuild cannot carry it and queues its Resolve: the second switch.
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") });
				yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
				const heads = yield* Effect.forEach(["okf/fix-a", "okf/fix-b"], (name) => world.remote.head(name));
				const lost = (yield* readRecord(world)).entries[1]?.localCommit ?? "";
				const outcome = only(
					yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(withSwitchFault(2, "before")),
				);
				assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
				if (outcome._tag === "Refused") {
					assert.strictEqual(outcome.code, "checkout-moved");
					assert.include(outcome.message, lost.slice(0, 12));
					assert.include(outcome.message, "run okfit bundles settle kb, which puts back what the checkout lost");
				}
				assert.deepStrictEqual(
					yield* Effect.forEach(["okf/fix-a", "okf/fix-b"], (name) => world.remote.head(name)),
					heads,
				);

				yield* settleIn(world, github, "foreground");
				const b = (yield* readRecord(world)).entries[1];
				assert.strictEqual(b?.state, "needs-resolution");
				assert.deepStrictEqual(b?.reason, Option.some(REASONS.notCarried));
				const beta = readIn(world, "beta/idea.md") ?? "";
				assert.match(beta, /^<{7}/m);
				assert.include(beta, "Beta.");
				assert.strictEqual(
					readIn(world, "alpha/third.md"),
					NOTE("\n\nFix two."),
					"the working edit survived both runs",
				);
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("probe F: another entry lands after a failed update move; the change stays, the next update holds it", () =>
		otherMovesAfterFailedUpdate("land"),
	);

	it.effect("probe F, withdraw: another entry is withdrawn after a failed update move; the change stays", () =>
		otherMovesAfterFailedUpdate("withdraw"),
	);

	// R3-C1, probe NC: the landing upstream clashes with fix-a's change, so the finishing rebuild cannot carry it: the
	// entry is resolved from the commit the checkout held before the push, markers where it clashes.
	it.effect(
		"probe NC: the finishing move cannot carry fix-a: resolved with markers, the next update holds the change",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta."), "alpha/idea.md": NOTE("\n\nTheirs.") });
				mergePull(github, 2);
				const reports = yield* settleIn(world, github, "foreground");
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				assert.deepStrictEqual(
					outcomes.map((outcome) => outcome._tag),
					["NeedsResolution", "Landed"],
					JSON.stringify(reports),
				);
				const idea = readIn(world, "alpha/idea.md") ?? "";
				assert.match(idea, /^<{7}/m, "the markers the outcome names are there");
				assert.include(idea, "More.");
				assert.include(idea, "Theirs.");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(file.retired, []);
				assert.deepStrictEqual(
					file.conflicted.map((item) => item.path),
					["alpha/idea.md"],
				);
				assert.strictEqual(file.entries[0]?.state, "needs-resolution");
				yield* assertChangesHeld(world);

				yield* world.write("alpha/idea.md", NOTE("\n\nTheirs.\n\nMore."));
				const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.isTrue(outcome.checkoutMoved);
				yield* oneCommitOnMain(world, "okf/fix-a");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/other.md"]), "Fix one.");
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	// R3-C2, probe CB: the followed branch moves under fix-a's change after the failed move; the submit's settle step
	// finishes the move as a Resolve from the commit the checkout held, so the markers are there before any update.
	it.effect(
		"probe CB: the base moved after a failed move: the settle step resolves it; the update holds the change",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* checkFailed(world, github);
				yield* world.write("alpha/other.md", NOTE("\n\nFix one."));
				const first = updatedOf(only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-a")))));
				assert.isFalse(first.checkoutMoved);
				assert.deepStrictEqual((yield* readRecord(world)).retired, [{ topic: "fix-a", commit: entry.localCommit }]);
				yield* headAt(world, github, "okf/fix-a");
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
				yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
				const refused = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(refused._tag, "Refused", JSON.stringify(refused));
				if (refused._tag === "Refused") assert.strictEqual(refused.code, "unresolved-conflict");
				const idea = readIn(world, "alpha/idea.md") ?? "";
				assert.match(idea, /^<{7}/m);
				assert.include(idea, "More.");
				assert.deepStrictEqual((yield* readRecord(world)).retired, []);
				yield* assertChangesHeld(world);

				yield* world.write("alpha/idea.md", NOTE("\n\nTheirs.\n\nMore."));
				const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.isTrue(outcome.checkoutMoved);
				yield* oneCommitOnMain(world, "okf/fix-a");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/other.md"]), "Fix one.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/third.md"]), "Fix two.");
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"the finishing move fails: the real cause reported, fix-a needs a drop, nothing else ran, every submit is unsettled",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta.") });
				mergePull(github, 2);
				const text = recordText(world);
				const heads = yield* world.remoteHeads;
				const tips = yield* Effect.forEach(heads, (head) => world.remote.head(head));
				const merges = github.pulls.autoMerge.length;
				const reports = yield* withSwitchFailing(settleIn(world, github, "foreground"));
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				// The switch's own failure, with its real operation; its message is diagnostic text (stderr only).
				const cause = outcomes[2];
				assert.strictEqual(cause?._tag, "Failed", JSON.stringify(outcomes));
				if (cause?._tag === "Failed") {
					assert.strictEqual(cause.topic, "");
					assert.strictEqual(cause.operation, "checkout");
					assert.include(cause.message, "the switch was made to fail");
				}
				assert.deepStrictEqual(reports, [
					{
						_tag: "Settled",
						checkout: "kb",
						outcomes: [
							{
								_tag: "NeedsResolution",
								topic: "fix-a",
								pr: 1,
								reason: REASONS.unfinished,
								paths: [],
								check: Option.none(),
							},
							{
								_tag: "Failed",
								topic: "fix-b",
								operation: "finish",
								message: "settle did nothing for this entry while an earlier update's checkout move is unfinished",
							},
							cause as SettleOutcome,
						],
						// fix-b merged upstream and was not landed.
						behind: 1,
						pinDrift: false,
						onFollowed: false,
						conflicted: [],
						saved: [],
						unapplied: [],
						leftover: [],
						overwrittenGenerated: [],
					},
				]);
				assert.strictEqual(settleNext(outcomes[0] as SettleOutcome), "drop", "the way out a submit cannot give");
				assert.strictEqual(recordText(world), text, "the record is byte-identical: fix-b is not landed");
				assert.deepStrictEqual(yield* Effect.forEach(heads, (head) => world.remote.head(head)), tips, "nothing pushed");
				assert.strictEqual(github.pulls.autoMerge.length, merges, "no re-request");
				yield* assertChangesHeld(world);

				yield* world.write("beta/other.md", NOTE("\n\nAnother topic."));
				const outcome = only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-c"))));
				assert.deepStrictEqual(outcome, {
					_tag: "Refused",
					checkout: "kb",
					code: "unsettled",
					message: REASONS.unfinished,
				});
				assert.strictEqual(recordText(world), text);
				assert.deepStrictEqual(yield* world.remoteHeads, heads);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"--drop of the unfinished entry runs though the finish fails: saved from the pushed commit, both records gone, PR open",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				const heads = yield* world.remoteHeads;
				const tips = yield* Effect.forEach(heads, (head) => world.remote.head(head));
				// The finishing move's switch fails; the drop's own switch, the next one, works.
				const reports = yield* withSwitchFailing(
					settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] }),
					1,
				);
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				assert.deepStrictEqual(
					outcomes.slice(0, 2),
					[
						{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a-1.patch") },
						{
							_tag: "Failed",
							topic: "fix-b",
							operation: "finish",
							message: "settle did nothing for this entry while an earlier update's checkout move is unfinished",
						},
					],
					JSON.stringify(outcomes),
				);
				assert.strictEqual(outcomes[2]?._tag, "Failed", "the finishing move's own failure follows");
				// The pushed commit holds the whole change the pull request has: the first change and the fix.
				const patch = readFileSync(join(world.checkout, ".git", "okfit-settle", "fix-a-1.patch"), "utf8");
				assert.include(patch, "More.");
				assert.include(patch, "Fix one.");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(
					file.entries.map((entry) => entry.topic),
					["fix-b"],
				);
				assert.deepStrictEqual(file.retired, []);
				assert.deepStrictEqual(file.built, []);
				assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.", "the dropped change left the checkout");
				assert.strictEqual(pullOf(github, 1).info.state, "open", "the pull request is left open");
				assert.deepStrictEqual(yield* Effect.forEach(heads, (head) => world.remote.head(head)), tips, "nothing pushed");
				yield* assertChangesHeld(world);

				// Nothing is left to finish: a submit is no longer refused unsettled.
				yield* world.write("beta/other.md", NOTE("\n\nAnother topic."));
				const next = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-c")));
				assert.notStrictEqual(next._tag === "Refused" ? next.code : next._tag, "unsettled", JSON.stringify(next));
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("--drop of another entry waits while the finish fails: nothing dropped, the record unchanged", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);
			const text = recordText(world);
			// Only the finishing move's switch fails: a drop that ran would switch, and show.
			const reports = yield* withSwitchFailing(
				settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b"] }),
				1,
			);
			const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
			assert.deepStrictEqual(
				outcomes.slice(0, 2).map((outcome) => outcome._tag),
				["NeedsResolution", "Failed"],
				JSON.stringify(outcomes),
			);
			assert.strictEqual(recordText(world), text);
			assert.isTrue(existsSync(join(world.checkout, ".git", "okfit-submit.json")));
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("--drop naming the unfinished entry and another, the finish failing: both go in one move", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);
			const reports = yield* withSwitchFailing(
				settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a", "fix-b"] }),
				1,
			);
			const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
			assert.deepStrictEqual(
				outcomes.slice(0, 2).map((outcome) => outcome._tag),
				["Dropped", "Dropped"],
				JSON.stringify(outcomes),
			);
			const file = yield* readRecord(world);
			assert.deepStrictEqual(file.entries, []);
			assert.deepStrictEqual(file.retired, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("remote-only with an unfinished move: needs a foreground run, no GitHub read, push or record write", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);
			pullOf(github, 2).standing = { status: "DIRTY" };
			const text = recordText(world);
			const tip = yield* world.remote.head("okf/fix-b");
			const calls = github.pulls.calls.length;
			for (const mode of ["remote-only", "check"] as const) {
				const reports = yield* settleIn(world, github, mode);
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				assert.deepStrictEqual(
					outcomes,
					[
						{ _tag: "NeedsForeground", topic: "fix-a", pr: 1, action: "finish" },
						{ _tag: "NeedsForeground", topic: "fix-b", pr: 2, action: "finish" },
					],
					mode,
				);
			}
			assert.strictEqual(recordText(world), text);
			assert.strictEqual(yield* world.remote.head("okf/fix-b"), tip, "no repair push");
			assert.strictEqual(github.pulls.calls.length, calls, "nothing read from GitHub");
			yield* assertChangesHeld(world);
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
