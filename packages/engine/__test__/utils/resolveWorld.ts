/**
 * The set-up, the printed messages and the steps of the printed ways out that the `submit/resolve*.int.test.ts` suites
 * share: submits that update the pull request of an entry settle marked needs-resolution.
 */
import { assert } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { PullRequestInfo } from "@effected/github";
import { Effect, Option } from "effect";
import { REASONS } from "../../src/settle/outcome.js";
import type { SubmitOutcome } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import type { SettleGitHub, SettleWorld } from "./settleWorld.js";
import { mergePull, pullOf, readIn, readRecord, settleIn, submittedEntry, switchFails } from "./settleWorld.js";
import { NOTE, optionsFor, upstreamAdds } from "./submitWorld.js";

export const only = (outcomes: ReadonlyArray<SubmitOutcome>): SubmitOutcome => {
	assert.strictEqual(outcomes.length, 1, JSON.stringify(outcomes));
	return outcomes[0] as SubmitOutcome;
};

export const git = (world: SettleWorld, args: ReadonlyArray<string>) =>
	GitFixture.git(world.checkout, [...args]).pipe(Effect.map((out) => out.trim()));
export const remoteGit = (world: SettleWorld, args: ReadonlyArray<string>) =>
	GitFixture.git(world.remote.path, [...args]).pipe(Effect.map((out) => out.trim()));

/** The world after a real conflict settle resolved into the checkout: the entry marked, its file holding markers. */
export const resolved = (world: SettleWorld, github: SettleGitHub) =>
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
export const checkFailed = (world: SettleWorld, github: SettleGitHub) =>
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
export const oneCommitOnMain = (world: SettleWorld, branch: string) =>
	Effect.gen(function* () {
		assert.strictEqual(yield* remoteGit(world, ["rev-list", "--count", `main..${branch}`]), "1");
		assert.strictEqual(
			yield* remoteGit(world, ["rev-parse", `${branch}^1`]),
			yield* remoteGit(world, ["rev-parse", "main"]),
		);
	});

export const updatedOf = (outcome: SubmitOutcome) => {
	if (outcome._tag !== "Updated") throw new Error(`not Updated: ${JSON.stringify(outcome)}`);
	return outcome;
};

/** Runs `effect` with the checkout's forced switch made to fail (the first `times` ones), then turns the fault off. */
export const withSwitchFailing = <A, E, R>(effect: Effect.Effect<A, E, R>, times = Number.POSITIVE_INFINITY) =>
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
export const headAt = (world: SettleWorld, github: SettleGitHub, branch: string, n = 1) =>
	Effect.gen(function* () {
		const p = pullOf(github, n);
		p.info = PullRequestInfo.make({ ...p.info, headSha: yield* world.remote.head(branch) });
	});

/**
 * The check-failed route's first update with the checkout move made to fail: the push happened, the checkout still
 * holds the old local commit (now retired in the record) and the fix as a working edit.
 */
export const failedMove = (world: SettleWorld, github: SettleGitHub) =>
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
export const twoInFlightFailedMove = (world: SettleWorld, github: SettleGitHub) =>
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

export const gitFailure = (cwd: string, arg: string) =>
	GitCommandError.make({ kind: "failed", args: [arg], cwd, exitCode: 1, stderr: "made to fail" });

type Fault = <A, E, R>(run: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R | Git>;

/** Runs `run` with its `nth` checkout switch (from 1) failing: before git moves anything, or in its last step. */
export const withSwitchFault =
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

export const STOPPED_MOVE =
	"the change still conflicts with the followed branch, and okfit stopped while it moved the checkout onto it, so the files there may have changed; nothing was pushed; run okfit bundles settle kb, which names any backup holding edits the checkout lacks, and bring back what is missing before you submit again";

/** What a way out adds when okfit has no local commit of the entry, `pushed` being what its pull request holds. */
export const wholeChange = (pushed: string): string =>
	` make sure the files then hold the pull request's whole change: okfit has no local commit of it, so an update replaces it with what they hold (git -C kb show ${pushed.slice(0, 12)} prints it, git -C kb cherry-pick -n ${pushed.slice(0, 12)} brings back what they lack),`;

/** An update refused over the one commit `stray`, `tip` being where the checkout can go back to, `back` what follows it. */
export const strayRefusal = (stray: string, tip: string, back = ""): string =>
	`HEAD holds commits okfit did not record (${stray.slice(0, 12)}), so okfit will not update the pull request: the change it was opened for could be lost; keep them on a branch of your own first (git -C kb branch <name>), take them back as working edits with git -C kb reset ${tip.slice(0, 12)}, which leaves the files as they are,${back} then submit again`;

/** An update refused over `strays`, the newest first, with no commit to go back to and tracked changes not committed. */
export const commitFirst = (strays: ReadonlyArray<string>): string =>
	`HEAD holds commits okfit did not record (${short(strays)}), so okfit will not update the pull request: the change it was opened for could be lost; the checkout also has changes that are not committed, and the way back can undo some of them without a word, such as a file you deleted; commit them in a commit of their own first (git -C kb add -u, then git -C kb commit), then submit again, which says how to keep your commits`;

/** An update refused while `HEAD` lost the commit `recorded`, holds none of the user's and changes are not committed. */
export const lostCommitFirst = (recorded: string, branchOff = ""): string =>
	`HEAD no longer holds the local commit of a change still in flight (${short([recorded])}), so okfit will not update the pull request; the checkout also has changes that are not committed, and the way back can undo some of them without a word, such as a file you deleted; commit them in a commit of their own first (${branchOff}git -C kb add -A, then git -C kb commit), then submit again, which says how to keep your commits`;

/** Follows {@link commitFirst} with the commands it prints. The new commit's id. */
export const commitTracked = (world: SettleWorld) =>
	Effect.gen(function* () {
		yield* git(world, ["add", "-u"]);
		yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "the rest"]);
		return yield* git(world, ["rev-parse", "HEAD"]);
	});

/** An update refused off okf/local, which holds the one commit `stray`. */
export const awayRefusal = (stray: string): string =>
	`okf/local holds commits okfit did not record (${stray.slice(0, 12)}) and the checkout is not on it, so okfit will not update the pull request: they may be the change it was opened for; return to okf/local with git -C kb switch okf/local, then submit again, which says how to keep them`;

export const AND_RETURN = " return to okf/local with git -C kb switch okf/local, which keeps them,";

/** The commits that make an update refused, as the answer to a submit names them, whether or not there are edits. */
export const strayAnswer = (outcome: SubmitOutcome): string | undefined =>
	outcome._tag === "AlreadyOpen" ? outcome.unrecorded : outcome._tag === "Refused" ? outcome.message : undefined;

export const commitAll = (world: SettleWorld, message: string) =>
	Effect.gen(function* () {
		yield* git(world, ["add", "-A"]);
		yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message]);
		return yield* git(world, ["rev-parse", "HEAD"]);
	});

/**
 * Amends the checkout's last commit with every change. The new commit's id. Its author's time is set apart from the
 * committer's, as a real amend's is: within one second of the commit the two would be the same.
 */
export const amendAll = (world: SettleWorld) =>
	Effect.gen(function* () {
		yield* git(world, ["add", "-A"]);
		const amend = ["commit", "-q", "--amend", "--no-edit", "--date=2001-02-03T04:05:06Z"];
		yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", ...amend]);
		return yield* git(world, ["rev-parse", "HEAD"]);
	});

export const short = (commits: ReadonlyArray<string>): string =>
	commits.map((commit) => commit.slice(0, 12)).join(", ");

/** What the longer way out says of a part the user took out of the commit `recorded`, which `HEAD` at `head` lost. */
export const takenOut = (recorded: string, head: string): string =>
	` if you took something out of okfit's own commit of a change in flight, as an amend can, take that out again by hand, since bringing your commits back does not (git -C kb diff ${recorded.slice(0, 12)} ${head.slice(0, 12)} shows it; what your commits never had, such as a later fix, shows there as taken out too and must stay),`;

/**
 * An update refused with no commit to go back to: `mine` the user's commits, the oldest first, `older` those okfit made
 * before, `way` what follows saving them on a branch, and `rest` what is said last.
 */
export const longWay = (way: string, mine: ReadonlyArray<string>, older: ReadonlyArray<string>, rest: string): string =>
	`HEAD holds commits okfit did not record (${short([...[...mine].reverse(), ...older])}), so okfit will not update the pull request: the change it was opened for could be lost; keep them on a branch of your own first (git -C kb branch <name>), ${way}, then${
		mine.length === 0
			? ""
			: ` bring back what your commits change (${short(mine)}), one at a time and the oldest first, with git -C kb cherry-pick -n <commit>, and where it reports a conflict keep both changes in the file and git -C kb add it (do not copy whole files from your branch: those here may hold later fixes),`
	}${
		older.length === 0
			? ""
			: ` leave out what is an earlier version okfit made of a change in flight (${short(older)}), unless you amended it,`
	}${rest} submit again`;

export const TO_LOCAL = "return to okf/local with git -C kb switch okf/local";
export const TO_SETTLE =
	"switch to the followed branch, delete okf/local and run okfit bundles settle kb, which puts back the changes still in flight or says what to drop first";

/** Follows {@link TO_SETTLE}. */
export const throughSettle = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* git(world, ["switch", "-q", "main"]);
		yield* git(world, ["branch", "-q", "-D", "okf/local"]);
		yield* settleIn(world, github, "foreground");
	});

/** The pull request's commit as the record names it. */
export const pushedCommit = (world: SettleWorld) =>
	readRecord(world).pipe(Effect.map((file) => Option.getOrThrow(file.entries[0]?.pushedCommit ?? Option.none())));

/**
 * Follows the printed `answer`: every commit it says to bring back, in its order and with its command. Where git reports
 * a conflict, `clash` names the file and the text that keeps both changes; without one a conflict fails the test.
 */
export const bringBack = (
	world: SettleWorld,
	answer: string | undefined,
	clash?: readonly [path: string, both: string],
) =>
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
export const takeOut = (world: SettleWorld, answer: string | undefined, path: string) =>
	Effect.gen(function* () {
		const [, from = "", to = ""] = /\(git -C kb diff ([0-9a-f]{12}) ([0-9a-f]{12}) shows it/.exec(answer ?? "") ?? [];
		assert.include(yield* git(world, ["diff", from, to]), `diff --git a/${path} b/${path}\ndeleted file`);
		yield* git(world, ["rm", "-q", "-f", path]);
	});

/** The pull request's branch holds every one of `texts`, by path. */
export const pushedHolds = (world: SettleWorld, texts: ReadonlyArray<readonly [path: string, text: string]>) =>
	Effect.gen(function* () {
		for (const [path, text] of texts) {
			assert.include(yield* remoteGit(world, ["show", `okf/fix-a:${path}`]), text, path);
		}
	});

/** Every one of the user's `commits` is on a branch. */
export const onABranch = (world: SettleWorld, commits: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		for (const commit of commits) {
			assert.notStrictEqual(yield* git(world, ["branch", "--contains", commit]), "", `${commit} is on no branch`);
		}
	});

/** The required check fails again on what an update pushed: settle marks the entry, whose local commit is new. */
export const failsAgain = (world: SettleWorld, github: SettleGitHub, before: string) =>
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
export const squashMerged = (world: SettleWorld, github: SettleGitHub, files: Readonly<Record<string, string>>) =>
	Effect.gen(function* () {
		yield* upstreamAdds(world, files);
		mergePull(github);
	});

export const FAULTS: ReadonlyArray<readonly [label: string, fault: Fault]> = [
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
