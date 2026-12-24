import { Git } from "@effected/git";
import type { PullRequestInfo } from "@effected/github";
import { PullRequest } from "@effected/github";
import { Effect, Option, Result } from "effect";
import { MountGitError } from "../mounts/plumbing.js";
import { OBJECT_ID, failWith, inCheckout, printable } from "../submit/edits.js";
import type { HeadChecks, SettleStanding } from "../submit/github.js";
import { SubmitGitHub, checkName, classifyForSettle } from "../submit/github.js";
import type { InFlightEntry, InFlightFile, InFlightRecordError } from "../submit/inflight.js";
import type { SubmitRefusal } from "../submit/policy.js";
import { isTopic } from "../submit/policy.js";
import type { Signing } from "../submit/signing.js";
import type { SettleJob } from "./change.js";
import { REFUSAL, checkEntry, dropTracking, fetchTip, hasNamespace } from "./change.js";
import type { Ledger } from "./ledger.js";
import type { SettleMode, SettleOutcome } from "./outcome.js";
import { REASONS } from "./outcome.js";
import { rebuildEntry } from "./rebuild.js";

/** The cap on rebuild pushes and on auto-merge re-requests, per entry. */
const CAP = 3;

/** The cap on consecutive rebuild attempts that pushed nothing, per entry. */
const REJECTION_CAP = 10;

/**
 * What one settle run of a checkout shares across its entries.
 *
 * @internal
 */
export interface SettleRun {
	/** The checkout's job, its `base` the fetched followed branch; `signing` is resolved per repair. */
	readonly job: SettleJob;
	readonly mode: SettleMode;
	readonly signInBackground: boolean;
	readonly signTimeoutMillis: number;
	/** The record; the one wall a `check` run's writes stop at (it keeps them in memory). */
	readonly ledger: Ledger;
	/** Removes the checkout's paths, the token and credentials from a message. */
	readonly scrub: (text: string) => string;
	/** How a repair commit is signed, resolved once on first use. */
	readonly signing: Effect.Effect<Signing, SubmitRefusal, Git>;
	/** The entries whose recorded local commit is neither held nor okfit's own (`untrustedIndexes`): never acted on. */
	readonly untrusted: ReadonlySet<number>;
}

/**
 * Where one entry goes after its remote half: an outcome now, or a checkout move only a foreground run makes.
 *
 * @internal
 */
export type Step =
	| { readonly _tag: "Done"; readonly outcome: SettleOutcome }
	| { readonly _tag: "Land"; readonly index: number }
	| { readonly _tag: "Withdraw"; readonly index: number }
	| { readonly _tag: "Resolve"; readonly index: number; readonly paths: ReadonlyArray<string> };

/**
 * The topic an outcome names: the record's own when it is a topic, else `#<n>`, the entry's position in the record
 * from 1 (what `drop` takes for it).
 *
 * @internal
 */
export const shownTopic = (entry: InFlightEntry, index: number): string =>
	isTopic(entry.topic) ? entry.topic : `#${index + 1}`;

/** The pull request number an outcome names: a positive safe integer, else `0`. */
export const shownPr = (entry: InFlightEntry): number =>
	Option.match(entry.pr, { onNone: () => 0, onSome: (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0) });

/**
 * Why an entry is invalid, or none: a branch pattern with no namespace, or a record value `validateEntry` refuses. An
 * invalid entry is never acted on, and while one is in the record no checkout move is made (rebuilding the checkout
 * vets every entry it keeps).
 *
 * @internal
 */
export const invalidReason = (job: SettleJob, entry: InFlightEntry): Option.Option<string> => {
	if (!hasNamespace(job.policy.branchPattern)) return Option.some(REASONS.noNamespace);
	return Result.isFailure(checkEntry(job, entry)) ? Option.some(REASONS.badEntry) : Option.none();
};

/** The indexes of the record's entries that are invalid ({@link invalidReason}): no checkout move is made while any is. */
export const invalidIndexes = (job: SettleJob, file: InFlightFile): ReadonlySet<number> =>
	new Set(file.entries.flatMap((entry, index) => (Option.isSome(invalidReason(job, entry)) ? [index] : [])));

/**
 * Why the entry at `index` is not acted on: {@link invalidReason}, else `REASONS.untrustedCommit` when its recorded
 * local commit is not trusted. None: the entry may be settled.
 *
 * @internal
 */
export const refusalReason = (
	run: Pick<SettleRun, "job" | "untrusted">,
	entry: InFlightEntry,
	index: number,
): Option.Option<string> =>
	Option.orElse(invalidReason(run.job, entry), () =>
		run.untrusted.has(index) ? Option.some(REASONS.untrustedCommit) : Option.none(),
	);

/** Every local commit the record names: the entries' own, the retired ones and the ones a rebuild made (`built`). */
export const recordedCommits = (file: InFlightFile): ReadonlySet<string> =>
	new Set([
		...file.entries.map((entry) => entry.localCommit).filter((commit) => commit !== ""),
		...file.retired.map((item) => item.commit),
		...file.built,
	]);

/** A mark from Resolve: the entry's edits are working changes with markers, until a submit updates the pull request. */
const RESOLVE_MARKS: ReadonlySet<string> = new Set<string>([REASONS.conflict, REASONS.notCarried]);

const done = (outcome: SettleOutcome): Step => ({ _tag: "Done", outcome });

/** One entry while a run settles it: its current value, and the record writes and outcomes made from it. */
const entryContext = (run: SettleRun, index: number, read: InFlightEntry) => {
	let entry = read;
	const topic = () => shownTopic(entry, index);
	const pr = () => shownPr(entry);
	const save = (next: InFlightEntry): Effect.Effect<void, InFlightRecordError> =>
		Effect.suspend(() => {
			entry = next;
			return run.ledger.update(index, next);
		});
	const needsResolution = (reason: string, paths: ReadonlyArray<string> = [], check = Option.none<string>()) =>
		done({ _tag: "NeedsResolution", topic: topic(), pr: pr(), reason, paths, check });
	return {
		index,
		get entry() {
			return entry;
		},
		topic,
		pr,
		save,
		/** Reports a cause that clears by itself: never written to the record. */
		report: (reason: string) => needsResolution(reason),
		/** Marks the entry `needs-resolution` with a cause the agent must act on, and reports it. */
		mark: (reason: string, paths: ReadonlyArray<string> = [], check = Option.none<string>()) =>
			save({ ...entry, state: "needs-resolution", reason: Option.some(reason), conflictPaths: paths }).pipe(
				Effect.as(needsResolution(reason, paths, check)),
			),
		/** Clears a mark whose cause no longer holds. */
		clear: () => save({ ...entry, state: "open", reason: Option.none(), conflictPaths: [] }),
		needsResolution,
		needsForeground: (action: "land" | "resolve" | "withdraw" | "sign") =>
			done({ _tag: "NeedsForeground", topic: topic(), pr: pr(), action }),
		waiting: (on: "queue" | "checks" | "approval") => done({ _tag: "Waiting", topic: topic(), pr: pr(), on }),
		outcome: (tag: "Repaired" | "Requeued") => done({ _tag: tag, topic: topic(), pr: pr() }),
	};
};

type EntryContext = ReturnType<typeof entryContext>;

/**
 * Settles the entry at `index` as far as its pull request's state and the run's mode allow: reads, the lease push,
 * the auto-merge re-request and the record's marks. A checkout move is handed back as a `Land`, `Withdraw` or
 * `Resolve` step, only in a foreground run; any other mode reports `NeedsForeground`. Fails typed for a step that
 * failed; the caller turns that into `Failed`.
 *
 * @remarks
 * Only a cause the agent must act on by editing files is written as a mark (`needs-resolution`): a real conflict
 * (Resolve), a failed required check, and a rebuild that does not validate. Every other cause is reported as
 * `NeedsResolution` on each run it holds and never written, so it clears by itself. A failed-check or invalid-rebuild
 * mark is cleared once the pull request no longer stands that way, and the entry is then handled by its standing; a
 * Resolve mark stays while the pull request is open, until a submit updates it. Any mark is cleared when the pull
 * request merged or closed, and the entry is then landed or withdrawn by the state table; a Resolve mark's
 * conflict-marker edits then stay as unsubmitted edits, still listed in the record's `conflicted`.
 *
 * @internal
 */
export const settleEntry = (run: SettleRun, index: number) =>
	Effect.gen(function* () {
		const { job, mode, ledger } = run;
		const pulls = yield* PullRequest;
		const access = yield* SubmitGitHub;
		const read = ledger.at(index);
		if (read === undefined) return yield* Effect.die("settle: an entry was settled after it was removed");
		const it = entryContext(run, index, read);
		const foreground = mode === "foreground";
		const acts = mode !== "check";

		// Every record value is attacker-controllable: nothing is read or fetched for an entry before it passes.
		const refused = refusalReason(run, it.entry, index);
		if (Option.isSome(refused)) return it.report(refused.value);

		// The pull request: the recorded number, else the open one from the entry's branch.
		if (it.pr() === 0) {
			const open = (yield* pulls.listMergeStates({ head: it.entry.branch }))[0];
			if (open === undefined || !Number.isSafeInteger(open.pullRequest.number) || open.pullRequest.number <= 0) {
				return it.report(REASONS.noPullRequest);
			}
			yield* it.save({ ...it.entry, pr: Option.some(open.pullRequest.number) });
		}
		const number = it.pr();
		const [info, mergeState] = yield* Effect.all([pulls.get(number), pulls.mergeState(number)]);
		if (info.number !== number || info.head !== it.entry.branch || info.base !== job.followed) {
			return it.report(REASONS.notOurs);
		}
		const quiet =
			info.merged ||
			info.state === "closed" ||
			Option.isSome(mergeState.mergeQueueEntry) ||
			mergeState.mergeStateStatus === "DIRTY";
		const checks: HeadChecks = quiet ? { failedRequired: [] } : yield* access.headChecks(number, info.headSha);
		const standing: SettleStanding = classifyForSettle(
			{ pullRequest: info, mergeState },
			checks,
			job.policy.merge === "auto-squash",
		);
		const failedCheck = Option.map(Option.fromNullishOr(checks.failedRequired[0]), checkName);
		const gone = standing === "merged" || standing === "closed";

		// A mark: kept while its cause holds (reported again, nothing redone), else cleared and the standing decides.
		if (it.entry.state === "needs-resolution") {
			const stored = Option.getOrElse(it.entry.reason, () => "");
			const holds =
				!gone &&
				((RESOLVE_MARKS.has(stored) && it.entry.localCommit === "") ||
					(stored === REASONS.checkFailed && standing === "check-failed") ||
					(stored === REASONS.invalid && standing === "conflicting"));
			if (holds) {
				return it.needsResolution(
					stored,
					it.entry.conflictPaths.map(printable),
					standing === "check-failed" ? failedCheck : Option.none(),
				);
			}
			yield* it.clear();
		}

		// A version 1 entry takes the pull request's head as its pushed commit, only while that is one commit.
		if (acts && standing !== "merged" && Option.isNone(it.entry.pushedCommit)) {
			const adopted = yield* adoptHead(job, it.entry, info);
			if (Option.isSome(adopted)) yield* it.save({ ...it.entry, pushedCommit: adopted });
		}

		// The pull request is headed at the commit an earlier run tried to push and could not confirm: that push landed. It
		// counts as a repair and ends the rejections, as a push that answered does. (A run that died after its push had
		// counted it already: twice only reaches the cap sooner.)
		if (acts && OBJECT_ID.test(info.headSha) && Option.contains(it.entry.attemptedCommit, info.headSha)) {
			yield* it.save({
				...it.entry,
				pushedCommit: it.entry.attemptedCommit,
				attemptedCommit: Option.none(),
				repairs: it.entry.repairs + 1,
				rejections: 0,
			});
		}

		switch (standing) {
			case "merged":
				return foreground ? ({ _tag: "Land", index } satisfies Step) : it.needsForeground("land");
			case "closed":
				if (!foreground) return it.needsForeground("withdraw");
				if (it.entry.localCommit === "" && Option.isNone(it.entry.pushedCommit)) return it.report(REASONS.noCommit);
				return { _tag: "Withdraw", index } satisfies Step;
			case "queued":
				return it.waiting("queue");
			case "awaiting-checks":
				return it.waiting("checks");
			case "awaiting-approval":
				return it.waiting("approval");
			case "check-failed":
				return yield* it.mark(REASONS.checkFailed, [], failedCheck);
			case "dequeued": {
				if (!acts) return it.waiting("checks");
				if (it.entry.requeues >= CAP) return it.report(REASONS.requeueCap);
				// Counted before it is made, so a crash cannot reset the cap, and kept when GitHub refuses it: a refusing
				// GitHub does not change by itself, so the cap ends the retries.
				yield* it.save({ ...it.entry, requeues: it.entry.requeues + 1 });
				const requested = yield* Effect.result(pulls.setAutoMerge(info, "squash"));
				if (Result.isSuccess(requested)) return it.outcome("Requeued");
				return done({
					_tag: "Failed",
					topic: it.topic(),
					operation: "auto-merge",
					message: "GitHub refused the auto-merge request",
				});
			}
			case "conflicting":
				return yield* repair(run, it);
		}
	});

/**
 * The pull request's head as a version 1 entry's pushed commit: fetched from the checkout's origin, the same commit
 * GitHub reports, and exactly one commit beyond the fetched base. None otherwise; the lease's own guards still
 * decide any push. The tracking ref the fetch writes is removed again.
 */
const adoptHead = (job: SettleJob, entry: InFlightEntry, info: PullRequestInfo) =>
	Effect.gen(function* () {
		if (!OBJECT_ID.test(info.headSha)) return Option.none<string>();
		const tip = yield* fetchTip(job, job.dir, entry.branch).pipe(Effect.ensuring(dropTracking(job, entry.branch)));
		if (Option.isNone(tip) || tip.value !== info.headSha) return Option.none<string>();
		const git = yield* Git;
		const counted = yield* git
			.aheadBehind(job.dir, job.base, tip.value)
			.pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "adopt-head")));
		return counted.behind === 1 ? tip : Option.none<string>();
	});

/** The reason for each typed refusal the rebuild makes about the entry or its pull request, by `operation`. */
const REFUSED_REASONS: Readonly<Record<string, string>> = {
	[REFUSAL.noNamespace]: REASONS.noNamespace,
	[REFUSAL.invalidEntry]: REASONS.badEntry,
	[REFUSAL.invalidCommit]: REASONS.badEntry,
	[REFUSAL.noCommit]: REASONS.noCommit,
	[REFUSAL.noPullRequest]: REASONS.noPullRequest,
	[REFUSAL.notOurs]: REASONS.notOurs,
	[REFUSAL.outsideRoots]: REASONS.outsideRoots,
};

/** The reason for a typed refusal, or none for any other failure, which stays a failure. */
const refusedReason = (error: unknown): Option.Option<string> =>
	error instanceof MountGitError && Object.hasOwn(REFUSED_REASONS, error.operation)
		? Option.fromNullishOr(REFUSED_REASONS[error.operation])
		: Option.none();

/** A conflicting pull request: the rebuild and lease push, bounded, and what its result calls for. */
const repair = (run: SettleRun, it: EntryContext) =>
	Effect.gen(function* () {
		const { job, mode } = run;
		if (mode === "check") return it.waiting("checks");
		if (it.entry.repairs >= CAP) {
			// The cap reached by rebuilds that changed nothing says so: nothing was ever pushed for them.
			return it.report(
				Option.contains(it.entry.reason, REASONS.alreadyOnBase) ? REASONS.alreadyOnBase : REASONS.repairCap,
			);
		}
		if (it.entry.rejections >= REJECTION_CAP) return it.report(REASONS.rejectionCap);
		if (Option.isNone(it.entry.pushedCommit)) return it.report(REASONS.noCommit);
		if (mode === "remote-only" && job.policy.sign && !run.signInBackground) return it.needsForeground("sign");
		const signing = yield* run.signing;
		// Counted before the rebuild can push, so a stop whose outcome is unknown (the process died, a defect) keeps it.
		// It is given back, and `rejections` rises (but for `Conflict`, below), for an answer that proves no push happened
		// and that a later attempt could succeed: every typed failure (the push is the attempt's last fallible step, and a failed push the remote
		// did take is `Pushed`) and every typed result but `Pushed` and `Nothing`. A `Nothing` on an open pull request
		// keeps it: the same rebuild would answer the same every run, so it reaches the cap, remembered in `reason` (the
		// entry stays `open`) so the cap says why. `Pushed` sets `rejections` back to 0.
		const before = it.entry;
		yield* it.save({ ...before, repairs: before.repairs + 1 });
		const attempt = yield* Effect.result(
			rebuildEntry({ ...job, signing }, before, {
				extra: Option.none(),
				signTimeoutMillis: run.signTimeoutMillis,
				// A record that cannot be written does not hold the push back: the run is then no worse off than without it.
				beforePush: (commit) =>
					it
						.save({ ...it.entry, attemptedCommit: Option.some(commit) })
						.pipe(
							Effect.catch((error) => Effect.logWarning(`settle could not record the commit it pushes: ${error._tag}`)),
						),
			}),
		);
		// The give-back is bookkeeping: a write that fails is logged, and never replaces the answer it was for. A
		// `Conflict` does not raise `rejections`: the remote refused nothing, and the conflict waits for a foreground run to
		// resolve it, which ten background runs must not put behind the rejection cap.
		const giveBack = (rise: boolean) =>
			it
				.save({
					...before,
					rejections: before.rejections + (rise ? 1 : 0),
					reason: Option.none(),
					// Kept: a push that failed may have landed all the same.
					attemptedCommit: it.entry.attemptedCommit,
				})
				.pipe(Effect.catch((error) => Effect.logWarning(`settle could not give the repair count back: ${error._tag}`)));
		if (Result.isFailure(attempt)) {
			yield* giveBack(true);
			const reason = refusedReason(attempt.failure);
			return Option.isSome(reason) ? it.report(reason.value) : yield* Effect.fail(attempt.failure);
		}
		const rebuilt = attempt.success;
		if (rebuilt._tag === "Pushed") {
			// A re-request the policy asks for that did not take counts against the re-request cap.
			const missed = job.policy.merge === "auto-squash" && !rebuilt.autoMerge ? 1 : 0;
			yield* it.save({
				...it.entry,
				pushedCommit: Option.some(rebuilt.pushedCommit),
				attemptedCommit: Option.none(),
				requeues: it.entry.requeues + missed,
				rejections: 0,
				reason: Option.none(),
			});
			return it.outcome("Repaired");
		}
		if (rebuilt._tag === "Nothing") {
			// The base already holds the change: landed, or about to. The attempt stays counted (above).
			yield* it.save({ ...it.entry, reason: Option.some(REASONS.alreadyOnBase) });
			const info = yield* (yield* PullRequest).get(it.pr());
			if (!info.merged) return it.waiting("checks");
			return mode === "foreground" ? ({ _tag: "Land", index: it.index } satisfies Step) : it.needsForeground("land");
		}
		yield* giveBack(rebuilt._tag !== "Conflict");
		switch (rebuilt._tag) {
			case "Conflict":
				return mode === "foreground"
					? ({ _tag: "Resolve", index: it.index, paths: rebuilt.paths.map(printable) } satisfies Step)
					: it.needsForeground("resolve");
			case "Invalid":
				return yield* it.mark(REASONS.invalid);
			case "Foreign":
				return it.report(REASONS.foreign);
			case "InQueue":
				return it.waiting("queue");
			case "NotOpen":
				return it.waiting("checks");
			case "SigningUnavailable":
				return it.needsForeground("sign");
			case "Incomplete":
				// Only for a rebuild from working edits alone, which settle never asks for.
				return yield* Effect.die("settle: a rebuild of an entry's own commit was compared with it");
		}
	});
