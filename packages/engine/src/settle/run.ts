import type { GitCommandError, NotARepositoryError, UnknownRefError } from "@effected/git";
import { Git, GitRef } from "@effected/git";
import { GitHubClient, PullRequest, Repo } from "@effected/github";
import { Context, Effect, Option, Path, Result } from "effect";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import { failureText } from "../failureText.js";
import { joinHistory } from "../mounts/history.js";
import type { MountGitError } from "../mounts/plumbing.js";
import { UnknownCheckoutError } from "../mounts/run.js";
import { OBJECT_ID, inCheckout, printable } from "../submit/edits.js";
import { SubmitGitHub } from "../submit/github.js";
import type { InFlightEntry, InFlightFile, InFlightRecordError, RetiredCommit } from "../submit/inflight.js";
import { InFlightRecord, shownPr, shownTopic } from "../submit/inflight.js";
import { clearReplayLeftovers } from "../submit/leftoverTrees.js";
import { withCheckoutLock } from "../submit/lock.js";
import type { SubmitPolicy } from "../submit/policy.js";
import { LOCAL_BRANCH, NOT_CANDIDATE, SubmitRefusal, isTopic, policyOf } from "../submit/policy.js";
import type { GitHubSession } from "../submit/preflight.js";
import { checkoutOrigin, followedOf, githubSession, scrubber } from "../submit/preflight.js";
import { githubRepoRef } from "../submit/rules.js";
import type { Signing } from "../submit/signing.js";
import { resolveSigning } from "../submit/signing.js";
import { CARRIED_REF, unpin } from "./carried.js";
import type { SettleJob } from "./change.js";
import { fetchTip } from "./change.js";
import type { BackupJob, ReportedBackups } from "./checkout.js";
import { finishReported, refuseStrays, stoppedBackups } from "./checkout.js";
import type { SettleRun, Step } from "./entry.js";
import { invalidIndexes, recordedCommits, refusalReason, settleEntry } from "./entry.js";
import { makeLedger } from "./ledger.js";
import type { CheckoutMoves, Orphan } from "./moves.js";
import { checkoutMoves } from "./moves.js";
import type { SettleOptions, SettleOutcome, SettleRefusalCode, SettleReport } from "./outcome.js";
import { REASONS } from "./outcome.js";
import type { PutBack } from "./putBack.js";
import { putBackCarried } from "./putBack.js";
import type { RestoreResult } from "./restore.js";
import { restoreEntry } from "./restore.js";
import type { RetiredSplit, TrustJob } from "./trust.js";
import { goneBuilt, heldBy, readAdoption, readHeld, splitRetired, strandedBuilt, untrustedIndexes } from "./trust.js";

/**
 * Whether a background (`remote-only`) settle may make a signed repair commit: `[settle] sign_in_background` of the
 * consumer's merged config (the user's, the local and the project file), default `true`. A mounted bundle's own config
 * never sets it (`config-misplaced-key`).
 *
 * @public
 */
export const signInBackground = (set: BundleSet): boolean => set.config.settle?.sign_in_background ?? true;

const DEFAULT_SIGN_TIMEOUT_MILLIS = 30_000;

/** The submit refusals that mean the checkout's own git config was refused: its record is not read. */
const CONFIG_REFUSED = new Set<string>(["untrusted-config", "local-remote"]);

/** What a settle step can fail with: an entry's remote half, or the checkout's own steps after its preflight. */
type SettleFailure =
	| Effect.Error<ReturnType<typeof settleEntry>>
	| Effect.Error<ReturnType<typeof checkoutOrigin>>
	| Effect.Error<ReturnType<typeof followedOf>>
	| InFlightRecordError
	| MountGitError
	| GitCommandError
	| NotARepositoryError
	| UnknownRefError;

/**
 * A failure as an outcome's operation and message: `operation` names the step (a `MountGitError`'s own, a refusal's
 * code, else the error's tag); `message` is diagnostic text, scrubbed and printable, never GitHub's own text.
 */
const failure = (topic: string, scrub: (text: string) => string, error: SettleFailure): SettleOutcome => {
	switch (error._tag) {
		case "GitHubError":
		case "GitHubGraphQLError":
			return { _tag: "Failed", topic, operation: "github", message: "a GitHub request failed" };
		case "SubmitRefusal":
			return { _tag: "Failed", topic, operation: error.code, message: printable(scrub(error.message)) };
		case "MountGitError":
			return { _tag: "Failed", topic, operation: error.operation, message: printable(scrub(failureText(error))) };
		default:
			return { _tag: "Failed", topic, operation: error._tag, message: printable(scrub(failureText(error))) };
	}
};

/** Whether the checkout's `HEAD` differs from the gitlink the consumer's index records for it (none: no drift). */
const pinDriftOf = (set: BundleSet, checkout: CheckoutEntry, head: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const path = yield* Path.Path;
		const rel = path.relative(set.projectRoot, checkout.path).split(path.sep).join("/");
		if (rel === "" || rel.startsWith("../") || rel === ".." || path.isAbsolute(rel)) return false;
		// `ls-files -s` of the gitlink entry in the consumer's own index: never a command that descends into the checkout.
		const entries = yield* git.lsFiles(set.projectRoot, { pathspec: [rel] });
		const gitlink = entries.find((entry) => entry.mode === "160000" && entry.path === rel && entry.stage === 0);
		return gitlink !== undefined && gitlink.oid !== head;
	}).pipe(Effect.orElseSucceed(() => false));

/**
 * {@link settleCheckouts} with a GitHub session the caller opened: the session keeps its services in the caller's
 * scope, so they outlive this run. A submit's settle step passes the submit's own.
 *
 * @internal
 */
export const settleWithSession = Effect.fnUntraced(function* (
	set: BundleSet,
	options: Omit<SettleOptions, "token">,
	session: GitHubSession,
) {
	const dropping = (options.drop ?? []).length > 0;
	// A drop forgets entries of one checkout, chosen by name: refused before anything else otherwise.
	if (dropping && options.names.length !== 1) {
		return [
			{
				_tag: "Refused",
				checkout: "",
				code: "drop-needs-one-checkout",
				message: REASONS.dropNeedsOne,
			} satisfies SettleReport,
		];
	}
	if (options.restore !== undefined && options.names.length !== 1) {
		return [
			{
				_tag: "Refused",
				checkout: "",
				code: "restore-needs-one-checkout",
				message: REASONS.restoreNeedsOne,
			} satisfies SettleReport,
		];
	}
	const declared = set.checkouts.map((entry) => entry.name);
	for (const name of options.names) {
		if (!declared.includes(name)) return yield* new UnknownCheckoutError({ name, declared });
	}
	if (dropping && options.mode !== "foreground") {
		return [
			{
				_tag: "Refused",
				checkout: options.names[0] ?? "",
				code: "drop-needs-foreground",
				message: "dropping an in-flight entry changes the checkout, so it runs only in a foreground settle",
			} satisfies SettleReport,
		];
	}
	if (options.restore !== undefined && options.mode !== "foreground") {
		return [
			{
				_tag: "Refused",
				checkout: options.names[0] ?? "",
				code: "restore-needs-foreground",
				message: "restoring edits writes the checkout's files, so it runs only in a foreground settle",
			} satisfies SettleReport,
		];
	}
	const wanted = new Set(options.names);
	const named = options.names.length > 0;
	const selected = named ? set.checkouts.filter((entry) => wanted.has(entry.name)) : set.checkouts;

	const git = yield* Git;
	const record = yield* InFlightRecord;
	const tokenValue = session.tokenValue;

	/** The backups this run's reports name. Submit's own settle step (`lockHeld`) leaves them to the submit. */
	const reported: Array<ReportedBackups> = [];

	/** A checkout's typed failure as its report. */
	const asOutcome = (checkout: CheckoutEntry) => (error: SettleFailure) =>
		Effect.succeed(
			Option.some<SettleReport>(
				settledFailure(checkout.name, failure("", scrubber(checkout.real ?? checkout.path, tokenValue), error)),
			),
		);

	const settleOne = (checkout: CheckoutEntry) =>
		Effect.gen(function* () {
			const name = checkout.name;
			const dir = checkout.real ?? checkout.path;
			const refused = (code: SettleRefusalCode, message: string) =>
				Option.some<SettleReport>({ _tag: "Refused", checkout: name, code, message });

			const decided = policyOf(checkout, set.config);
			if (Result.isFailure(decided) && NOT_CANDIDATE.has(decided.failure.code)) {
				return named ? refused(decided.failure.code, decided.failure.message) : Option.none<SettleReport>();
			}
			const origin = yield* Effect.result(checkoutOrigin(set, checkout, dir));
			if (Result.isFailure(origin) && origin.failure instanceof SubmitRefusal) {
				const refusal = origin.failure;
				// A refused config: the record in its git directory is not read, so only a named checkout reports.
				if (CONFIG_REFUSED.has(refusal.code)) {
					return named ? refused(refusal.code, refusal.message) : Option.none<SettleReport>();
				}
			}
			const gitDir = yield* git.gitDir(dir).pipe(inCheckout);
			const scrub = (text: string) => scrubber(dir, tokenValue)(text.split(gitDir).join("<git-dir>"));
			// From the record on, one place adds the backups whose move stopped to whatever a foreground run answers. Submit's
			// own settle step (`lockHeld`) reports only what it moved.
			let back: PutBack | undefined;
			return yield* Effect.gen(function* () {
				const offline = yield* record.read(gitDir);
				const empty = offline.entries.length + offline.retired.length + offline.built.length === 0;
				const foreground = options.mode === "foreground";
				if (empty && !(foreground && offline.carried !== undefined)) {
					if (foreground && options.lockHeld !== true) yield* dropPin(dir, gitDir);
					return nothingInFlight(name, options);
				}
				if (Result.isFailure(decided)) return refused(decided.failure.code, decided.failure.message);
				if (Result.isFailure(origin)) {
					const error = origin.failure;
					return error instanceof SubmitRefusal
						? refused(error.code, printable(scrub(error.message)))
						: yield* Effect.fail(error);
				}
				const policy = decided.success;
				const url = origin.success;
				/** `body` under the checkout's lock, which a submit may hold already; none when another run holds it. */
				const underLock = <A, E, R>(body: Effect.Effect<A, E, R>) =>
					options.lockHeld === true
						? Effect.asSome(body)
						: withCheckoutLock(gitDir, body).pipe(
								Effect.asSome,
								Effect.catchTag("CheckoutBusy", () => Effect.succeedNone),
							);
				const busy = Option.some<SettleReport>({ _tag: "Busy", checkout: name });
				// First of all, and with no token or network: the edits a stopped move left out of the checkout.
				if (foreground && offline.carried !== undefined) {
					const done = yield* underLock(putBackStopped({ checkout, dir, gitDir }, options.lockHeld === true));
					if (Option.isNone(done)) return busy;
					back = done.value;
					if (empty) return nothingInFlight(name, options);
				}
				const repo = githubRepoRef(checkout.repo);
				if (Option.isNone(repo)) {
					return refused("not-github", `${checkout.repo} is not on github.com, so settle has no pull request to read`);
				}
				// With no entry, only a commit the checkout still holds is left to settle: a record naming none is cleared here,
				// before a token is asked for.
				if (offline.entries.length === 0) {
					const cleared = yield* underLock(pruneSettled({ checkout, dir }, gitDir, options.mode !== "check"));
					if (Option.isNone(cleared)) return busy;
					if (cleared.value) return nothingInFlight(name, options);
				}
				const resolved = yield* session.token;
				if (Result.isFailure(resolved)) return refused("no-token", resolved.failure.message);
				const context = yield* session.services(resolved.success);

				const body = settleLocked(set, checkout, { dir, gitDir, url, policy, options, scrub }).pipe(
					Effect.provideService(PullRequest, Context.get(context, PullRequest)),
					Effect.provideService(GitHubClient, Context.get(context, GitHubClient)),
					Repo.provide(repo.value),
				);
				return Option.getOrElse(yield* underLock(body), () => busy);
			}).pipe(
				Effect.catch(asOutcome(checkout)),
				Effect.map((report) => (back === undefined ? report : withPutBack(name, report, back))),
				Effect.flatMap((report) =>
					options.mode === "foreground" && options.lockHeld !== true
						? withStopped({ checkout, dir, gitDir }, report)
						: Effect.succeed(report),
				),
				Effect.tap((report) =>
					Effect.sync(() => {
						const settled = Option.getOrUndefined(report);
						if (settled?._tag === "Settled" && options.lockHeld !== true)
							reported.push({ gitDir, saved: settled.saved });
					}),
				),
			);
		}).pipe(Effect.catch(asOutcome(checkout)));

	const reports = yield* Effect.forEach(selected, settleOne);
	// Only now is every kept backup sure to be named, so only now do they stop saying that their move stopped.
	yield* finishReported(reported);
	return reports.flatMap((report) => Option.toArray(report));
}, Effect.scoped);

/**
 * Settle the in-flight pull requests of writable mounted checkouts: read each one's state, and do what it calls for
 * as far as `options.mode` allows.
 *
 * @remarks
 * A run with `drop` set is refused before anything else unless it names exactly one checkout (a single `Refused`
 * report, `drop-needs-one-checkout`, checkout `""`), and unless it is a foreground run (`drop-needs-foreground`). A run
 * with `restore` set likewise (`restore-needs-one-checkout`, `restore-needs-foreground`); it settles every other entry
 * and then puts that one's lost edits back.
 *
 * Per checkout, never failing the run for one checkout: the policy (`policyOf`; with no names a checkout that is not a
 * candidate is skipped), the checkout's own gates (its git config against the allow-list, its origin as written, a
 * local origin, an operation in progress); then the in-flight record, read offline, and a checkout with nothing in
 * flight yields no report and makes no network call. A foreground run then puts back the working edits an earlier move
 * set aside and stopped before it brought back (`putBack`; any other mode reports `finish` and touches nothing), under
 * the lock and before a token is asked for: when that fails, nothing else is done. Then a GitHub repository and a token (else `Refused` with
 * submit's code), the checkout's lock in every mode (`Busy` when another run holds it; not taken when `lockHeld`),
 * the record read again, the followed branch fetched into `refs/remotes/origin/<followed>` and read by that full ref
 * as the base. A local commit okfit made and a stopped run never recorded is recorded next; several for one entry are a
 * `Failed` `adopt` outcome, and nothing else is done. A foreground run then drops the `drop` entries first; a `drop`
 * name that matches no entry is a `Failed` outcome (`drop`, topic `""`) after the entries'. A commit the checkout holds
 * and the record names with no entry left for it has a row of its own after the entries', and no checkout move is made
 * until `drop` names every such commit. Each other entry is settled by its pull request's state
 * ({@link SettleOutcome}); its typed failure is its `Failed` outcome and the other entries still run. A foreground run
 * then makes the checkout moves (Land, Withdraw, Resolve), one switch each. The report carries one outcome per entry,
 * in record order. A recorded commit neither `HEAD` nor `okf/local` holds is put back by one more move when nothing else
 * moved the checkout. A foreground run, one with nothing in flight included, also names in `leftover` each backup whose
 * move stopped and whose edits the working tree does not show; nothing is refused or removed because of it.
 *
 * Fails only with `UnknownCheckoutError`, for a name the set does not declare, before anything runs.
 *
 * @public
 */
export const settleCheckouts = Effect.fn("Settle.settleCheckouts")(function* (set: BundleSet, options: SettleOptions) {
	// One token and one client per run, asked for by the first checkout that needs them.
	const session = githubSession(options.token ?? Option.none(), yield* SubmitGitHub, yield* Effect.scope);
	return yield* settleWithSession(set, options, session);
}, Effect.scoped);

/** A `restore` topic that matched no entry: reported, never echoed. */
const RESTORE_MISS: SettleOutcome = {
	_tag: "Failed",
	topic: "",
	operation: "restore",
	message: REASONS.restoreMiss,
};

/** A `drop` name that matched no entry: reported, never echoed. */
const dropMiss = (): SettleOutcome => ({ _tag: "Failed", topic: "", operation: "drop", message: REASONS.dropMiss });

/**
 * A checkout with nothing in flight: no report, and no network call; under a `drop` or a `restore` (one named
 * checkout), each name is a miss.
 */
const nothingInFlight = (checkout: string, options: SettleOptions): Option.Option<SettleReport> => {
	const misses = [...(options.drop ?? []).map(dropMiss), ...(options.restore === undefined ? [] : [RESTORE_MISS])];
	return misses.length === 0 ? Option.none() : Option.some(settledWith(checkout, misses));
};

/**
 * `report` with the backups whose move stopped in `leftover`: a report of its own when nothing is in flight. A notice
 * only: it reads, takes no lock, asks for no token and refuses nothing. `Busy` and `Refused` have no list and stay.
 */
const withStopped = (job: BackupJob, report: Option.Option<SettleReport>) =>
	Effect.gen(function* () {
		const settled = Option.getOrElse(report, () => settledWith(job.checkout.name, []));
		if (settled._tag !== "Settled") return report;
		const read = yield* Effect.result(stoppedBackups(job));
		if (Result.isFailure(read)) {
			const { message } = read.failure;
			return Option.some<SettleReport>({
				...settled,
				outcomes: [...settled.outcomes, { _tag: "Failed", topic: "", operation: "backups", message }],
			});
		}
		if (read.success.length === 0) return report;
		const names = new Set([...settled.leftover, ...read.success.filter((name) => !settled.saved.includes(name))]);
		return Option.some<SettleReport>({ ...settled, leftover: [...names].sort() });
	});

/**
 * {@link putBackCarried} for a foreground run, over the record read again under the lock: nothing to do when another run
 * did it meanwhile. A submit's own settle step names no leftover backup, so there an unreadable commit stays recorded.
 */
const putBackStopped = (job: BackupJob, inSubmit: boolean) =>
	Effect.gen(function* () {
		const file = yield* (yield* InFlightRecord).read(job.gitDir);
		if (file.carried === undefined) return undefined;
		const ledger = yield* makeLedger(job.gitDir, file, true);
		return yield* putBackCarried(job, ledger, file.carried, { keepUnreadable: inSubmit });
	});

/** The ref a run killed between its last record write and the ref's removal left: removed under the lock. Best effort. */
const dropPin = (dir: string, gitDir: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		if (!(yield* git.refExists(dir, CARRIED_REF).pipe(inCheckout))) return;
		const free = Effect.gen(function* () {
			const file = yield* (yield* InFlightRecord).read(gitDir);
			if (file.carried === undefined) yield* unpin(dir);
		});
		yield* withCheckoutLock(gitDir, free);
	}).pipe(Effect.ignore);

/** `report` with what was put back before the rest of the run; a report of its own when the run had none. */
const withPutBack = (
	checkout: string,
	report: Option.Option<SettleReport>,
	back: PutBack,
): Option.Option<SettleReport> => {
	if (back.putBack.length + back.unapplied.length + back.saved.length === 0) return report;
	const settled = Option.getOrElse(report, () => settledWith(checkout, []));
	if (settled._tag !== "Settled") return report;
	const both = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => [...new Set([...a, ...b])].sort();
	return Option.some<SettleReport>({
		...settled,
		...(back.putBack.length === 0 ? {} : { putBack: back.putBack }),
		conflicted: both(settled.conflicted, back.conflicted),
		saved: both(settled.saved, back.saved),
		unapplied: both(settled.unapplied, back.unapplied),
		leftover: settled.leftover.filter((name) => !back.saved.includes(name)),
	});
};

/**
 * What the commits the record names are to the checkout: the held ids, the retired ones split, and every held one whose
 * entry is gone (the retired first, then the `built`), each commit once.
 */
const readCommits = (job: TrustJob, file: InFlightFile) =>
	Effect.gen(function* () {
		const held = yield* readHeld(job, file);
		const split: RetiredSplit = splitRetired(file, held);
		const found = [...split.orphans, ...(yield* strandedBuilt(job, file, held))];
		const orphans: ReadonlyArray<RetiredCommit> = [...new Map(found.map((item) => [item.commit, item])).values()];
		return { held, split, orphans };
	});

/** The `built` ids the checkout no longer holds. The branch is read only when there are ids to judge. */
const readGoneBuilt = (job: TrustJob, file: InFlightFile, held: ReadonlySet<string>, unfinished: boolean) =>
	Effect.gen(function* () {
		if (file.built.length === 0) return [];
		const git = yield* Git;
		const branch = yield* git.currentBranch(job.dir).pipe(inCheckout);
		return goneBuilt(file, held, { onLocal: Option.contains(branch, LOCAL_BRANCH), unfinished });
	});

/**
 * Whether the record, read again under the lock, names nothing to settle: no entry, and no commit the checkout holds.
 * What it still named then leaves it (`write: false`: in memory only). No network call.
 */
const pruneSettled = (job: TrustJob, gitDir: string, write: boolean) =>
	Effect.gen(function* () {
		const file = yield* (yield* InFlightRecord).read(gitDir);
		if (file.entries.length > 0) return false;
		const { held, split, orphans } = yield* readCommits(job, file);
		if (orphans.length > 0) return false;
		const ledger = yield* makeLedger(gitDir, file, write);
		yield* ledger.prune({ retired: split.gone, built: yield* readGoneBuilt(job, file, held, false) });
		return true;
	});

/**
 * Each orphan with what a report shows it by: its topic when that is a topic and no entry has it, else `#<n>`, counting
 * on from the entries by its place among the orphans.
 */
const nameOrphans = (file: InFlightFile, orphans: ReadonlyArray<RetiredCommit>): ReadonlyArray<Orphan> => {
	const live = new Set(file.entries.map((entry) => entry.topic));
	return orphans.map((item, place) => ({
		...item,
		shown: isTopic(item.topic) && !live.has(item.topic) ? item.topic : `#${file.entries.length + place + 1}`,
	}));
};

/** Each orphan's row, in order: what a move came to for it, else that only a drop takes it out. */
const orphanRows = (orphans: ReadonlyArray<Orphan>, moves: CheckoutMoves | undefined): ReadonlyArray<SettleOutcome> =>
	orphans.map(
		({ commit, shown }): SettleOutcome =>
			moves?.done().orphans.get(commit) ?? {
				_tag: "NeedsResolution",
				topic: shown,
				pr: 0,
				reason: REASONS.orphanCommit,
				paths: [],
				check: Option.none(),
			},
	);

/** Record order. */
const byIndex = (a: number, b: number): number => a - b;

/** What a retired commit's entry has no pushed commit for: the finishing move could not even be planned. */
const NOT_PLANNED =
	"no in-flight entry of a retired commit's topic records the pushed commit okfit rebuilds it from, so the move could not be planned";

/** What the entries an unfinished move holds back get: nothing was done for them. */
const HELD_BACK = "settle did nothing for this entry while an earlier update's checkout move is unfinished";

/**
 * The outcomes of a foreground run whose finishing move failed. A `drop` of an unfinished entry (one whose topic has a
 * retired commit and whose change is its pushed commit) still runs: its change is saved from the pushed commit (the
 * whole change the pull request holds), else, when that cannot be read, from the retired commit, and the entry and its
 * retired commit leave the record. The other dropped entries go in the same move (kept, one could be resolved there, and
 * its change would then be working edits no drop can save); without a dropped unfinished entry they wait for a finish that
 * succeeds. Each unfinished entry not dropped is `NeedsResolution` `unfinished` (whose `next` is `drop`); every other
 * entry not dropped is `NeedsResolution` with its reason when it is invalid or its commit is not trusted, else `Failed`
 * `finish`. The failed move's own outcomes (its real operation and diagnostic message) follow as checkout-level `Failed`,
 * or one `finish` failure when the move could not be planned.
 * The entries in `forgotten` were dropped, or failed to be, before the finish: they keep that outcome and are not in
 * `drops`. One the finishing move itself dropped before a later step failed keeps its outcome too.
 *
 * `orphans` are the held commits whose entry is gone; `tried` says whether the drop named every one, so a finishing move
 * was asked for. If not, no move is made here either, a drop included. If so, they go in this drop's move too, which
 * also runs when nothing is unfinished and entries were named with them (one of those may be what blocked the finish).
 * Their rows follow the entries'; with no unfinished entry those rows say why, and nothing is added after them.
 */
const unfinishedReport = (
	run: Pick<SettleRun, "job" | "untrusted">,
	file: InFlightFile,
	moves: CheckoutMoves,
	drops: ReadonlySet<number>,
	forgotten: ReadonlySet<number>,
	orphans: ReadonlyArray<Orphan>,
	tried: boolean,
) =>
	Effect.gen(function* () {
		const apart = new Set(orphans.map(({ commit }) => commit));
		const waiting = new Set(file.retired.filter((item) => !apart.has(item.commit)).map((item) => item.topic));
		const unfinished = file.entries.flatMap((entry, index) =>
			entry.localCommit === "" && waiting.has(entry.topic) ? [index] : [],
		);
		const causes = new Map(
			[...moves.done().outcomes].filter(([index, outcome]) => !forgotten.has(index) && outcome._tag !== "Dropped"),
		);
		const own = unfinished.some((index) => drops.has(index));
		if (tried && drops.size > 0 && (own || unfinished.length === 0)) {
			yield* moves.drop([...drops].sort(byIndex), orphans);
		}
		const after = moves.done().outcomes;
		const perEntry = file.entries.map((entry, index): SettleOutcome => {
			const made = after.get(index);
			// An outcome a drop made (Dropped, or its own failure), never the finishing move's, which follows below.
			if (made !== undefined && made !== causes.get(index)) return made;
			const topic = shownTopic(entry, index);
			const needs = (reason: string): SettleOutcome => ({
				_tag: "NeedsResolution",
				topic,
				pr: shownPr(entry),
				reason,
				paths: [],
				check: Option.none(),
			});
			if (unfinished.includes(index)) return needs(REASONS.unfinished);
			// An invalid or untrusted entry says so, as a run that gets past the finish does: dropping it with the unfinished
			// ones is the way out when it is what blocks the finishing move.
			return Option.match(refusalReason(run, entry, index), {
				onSome: needs,
				onNone: (): SettleOutcome => ({ _tag: "Failed", topic, operation: "finish", message: HELD_BACK }),
			});
		});
		const seen = new Set<string>();
		const why = [...causes.values()].flatMap((cause): ReadonlyArray<SettleOutcome> => {
			if (cause._tag !== "Failed") return [];
			const key = `${cause.operation}\n${cause.message}`;
			if (seen.has(key)) return [];
			seen.add(key);
			return [{ ...cause, topic: "" }];
		});
		const rows = [...perEntry, ...orphanRows(orphans, moves)];
		if (unfinished.length === 0 || !tried) return rows;
		return [
			...rows,
			...(why.length > 0 ? why : [{ _tag: "Failed", topic: "", operation: "finish", message: NOT_PLANNED } as const]),
		];
	});

/** A checkout-level failure after its preflight: one `Failed` outcome, nothing else known. */
const settledFailure = (checkout: string, outcome: SettleOutcome): SettleReport => settledWith(checkout, [outcome]);

/** A `Settled` report holding only `outcomes`: nothing about the checkout itself was read. */
const settledWith = (checkout: string, outcomes: ReadonlyArray<SettleOutcome>): SettleReport => ({
	_tag: "Settled",
	checkout,
	outcomes,
	behind: 0,
	pinDrift: false,
	onFollowed: false,
	conflicted: [],
	saved: [],
	unapplied: [],
	leftover: [],
	overwrittenGenerated: [],
});

interface Prepared {
	readonly dir: string;
	readonly gitDir: string;
	readonly url: string;
	readonly policy: SubmitPolicy;
	readonly options: SettleOptions;
	readonly scrub: (text: string) => string;
}

/**
 * The index reset a move killed between its re-apply and that reset did not reach: when the index is unmerged and
 * every unmerged path is one the record lists as conflicted, the index goes back to `HEAD`. No file is touched. An
 * unmerged path the record does not list is the user's own merge: it stays, and the move refuses it.
 */
const clearUnmerged = (dir: string, file: InFlightFile) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const unmerged = (yield* git.lsFiles(dir)).filter((entry) => entry.stage !== 0);
		const listed = new Set(file.conflicted.map((item) => item.path));
		if (unmerged.length === 0 || !unmerged.every((entry) => listed.has(entry.path))) return;
		yield* git.reset(dir, { mode: "mixed", ref: yield* git.revParse(dir, "HEAD") });
	}).pipe(inCheckout);

/** The settle of one checkout once its preflight passed, under its lock: fetch, each entry, the moves, the report. */
const settleLocked = (set: BundleSet, checkout: CheckoutEntry, prepared: Prepared) =>
	Effect.gen(function* () {
		const { dir, gitDir, url, policy, options, scrub } = prepared;
		const git = yield* Git;
		const record = yield* InFlightRecord;
		const read: InFlightFile = yield* record.read(gitDir);
		if (read.entries.length === 0 && (yield* pruneSettled({ checkout, dir }, gitDir, options.mode !== "check"))) {
			return nothingInFlight(checkout.name, options);
		}
		const fail = (operation: string, message: string) =>
			Option.some(settledFailure(checkout.name, { _tag: "Failed", topic: "", operation, message }));
		if (options.mode === "foreground" && read.conflicted.length > 0) yield* clearUnmerged(dir, read);
		if (options.mode === "foreground" && read.carried === undefined) yield* unpin(dir).pipe(Effect.ignore);
		// Which recorded commits the checkout still holds: a git failure here fails the run, and nothing is pruned.
		const { held: recordedHeld, split, orphans: heldOrphans } = yield* readCommits({ checkout, dir }, read);
		// An unfinished one means an update pushed and its checkout move did not finish, and an orphan would be lost by a
		// move: nothing else may happen to the checkout until a foreground run finishes or drops it, so any other mode
		// reports that and touches nothing (no fetch, no push, no record write).
		if (
			(read.carried !== undefined || split.unfinished.length + heldOrphans.length > 0) &&
			options.mode !== "foreground"
		) {
			return Option.some(
				settledWith(
					checkout.name,
					[
						...read.entries.map((entry, index) => ({ topic: shownTopic(entry, index), pr: shownPr(entry) })),
						...nameOrphans(read, heldOrphans).map(({ shown }) => ({ topic: shown, pr: 0 })),
					].map((row): SettleOutcome => ({ _tag: "NeedsForeground", ...row, action: "finish" })),
				),
			);
		}

		const followed = yield* followedOf(checkout, dir, url);
		if (followed === "" || !GitRef.isBranchName(followed)) {
			return fail("follow-state", "the checkout follows no branch okfit can name");
		}
		// Before any count of commits. When it fails, so does the fetch below.
		yield* joinHistory(dir, url, followed).pipe(inCheckout, Effect.ignore);
		if (options.mode !== "check") yield* clearReplayLeftovers(dir, followed);
		const unsigned: Signing = { sign: false };
		const draft: SettleJob = {
			checkout,
			dir,
			gitDir,
			url,
			followed,
			base: "",
			set,
			policy,
			signing: unsigned,
			consumer: Option.none(),
		};
		const tip = yield* fetchTip(draft, dir, followed);
		if (Option.isNone(tip) || !OBJECT_ID.test(tip.value)) {
			return fail("fetch", `the followed branch ${followed} is not on the remote`);
		}
		const job: SettleJob = { ...draft, base: tip.value };
		const ledger = yield* makeLedger(gitDir, read, options.mode !== "check");
		// Before anything else is moved, pushed, marked or pruned: a local commit okfit made and a stopped run never wrote
		// down is recorded, or the next move would drop it. With several to choose from the run does nothing.
		const { adopted, ambiguous } = yield* readAdoption(job, read);
		if (ambiguous.length > 0) {
			return Option.some(
				settledWith(
					checkout.name,
					ambiguous.map(
						({ index, message }): SettleOutcome => ({
							_tag: "Failed",
							topic: shownTopic(read.entries[index] as InFlightEntry, index),
							operation: "adopt",
							message,
						}),
					),
				),
			);
		}
		yield* ledger.updateAll(adopted);
		/** The record as this run starts from it: every entry at the index it was read at. */
		const file = ledger.file();
		const held = new Set([...recordedHeld, ...adopted.map(([, entry]) => entry.localCommit)]);
		const untrusted = yield* untrustedIndexes(job, file, held);
		let signing: Option.Option<Signing> = Option.none();
		const run: SettleRun = {
			job,
			mode: options.mode,
			signInBackground: options.signInBackground,
			signTimeoutMillis: options.signTimeoutMillis ?? DEFAULT_SIGN_TIMEOUT_MILLIS,
			ledger,
			scrub,
			signing: Effect.suspend(() =>
				Option.isSome(signing)
					? Effect.succeed(signing.value)
					: resolveSigning(policy, dir).pipe(Effect.tap((value) => Effect.sync(() => (signing = Option.some(value))))),
			),
			untrusted,
		};
		// A retired commit of a finished move leaves the record: one the checkout no longer holds, and one the followed
		// branch holds, which no move could leave out of `HEAD`.
		const inBase = yield* heldBy(
			job,
			heldOrphans.map((item) => item.commit),
			job.base,
		);
		// So does a rebuilt commit's id the checkout no longer holds, or the followed branch does. A read that fails fails
		// the run.
		yield* run.ledger.prune({
			retired: [...split.gone, ...split.orphans.filter((item) => inBase.has(item.commit))],
			built: [
				...(yield* readGoneBuilt(job, file, held, split.unfinished.length > 0)),
				...file.built.filter((commit) => inBase.has(commit)),
			],
		});
		const orphans = nameOrphans(
			file,
			heldOrphans.filter((item) => !inBase.has(item.commit)),
		);
		if (file.entries.length + orphans.length === 0) return nothingInFlight(checkout.name, options);
		// The commits the record names include the ones a submit retired that HEAD may still hold.
		const moves =
			options.mode === "foreground"
				? checkoutMoves(run, recordedCommits(file), new Set([...invalidIndexes(job, file), ...untrusted]))
				: undefined;

		// Drops are matched first: a topic matched exactly, or `#<n>` (by position, from 1) for an entry whose topic is
		// not a topic. An orphan is matched by what its row shows. A name that matches nothing is reported, never echoed.
		const matchesOf = (name: string) =>
			file.entries.flatMap((entry, index) => (shownTopic(entry, index) === name ? [index] : []));
		const names = new Set(options.drop ?? []);
		const drops = new Set([...names].flatMap(matchesOf));
		const missed = (options.drop ?? []).filter(
			(name) => matchesOf(name).length === 0 && !orphans.some(({ shown }) => shown === name),
		).length;
		// The entry to restore; one this run drops is gone, so its name matches nothing.
		const restoring = file.entries.findIndex(
			(entry, index) => options.restore !== undefined && entry.topic === options.restore && !drops.has(index),
		);
		const misses = [
			...Array.from({ length: missed }, dropMiss),
			...(options.restore !== undefined && restoring < 0 ? [RESTORE_MISS] : []),
		];

		// A dropped entry whose commit the checkout does not hold leaves the record with no checkout move, so neither a
		// stray commit nor a finish that fails holds it back. Unless `HEAD` may hold a rebuilt copy of one: then only a move
		// takes that copy out of the checkout. An orphan is no entry's copy.
		const locals = new Set(file.entries.map((entry) => entry.localCommit));
		const strays = new Set(orphans.map(({ commit }) => commit));
		const copyHeld = file.built.some((commit) => held.has(commit) && !locals.has(commit) && !strays.has(commit));
		const isLoose = (index: number) => {
			const local = file.entries[index]?.localCommit ?? "";
			return local !== "" && !held.has(local);
		};
		const forgotten = new Set(moves === undefined || copyHeld ? [] : [...drops].filter(isLoose).sort(byIndex));
		if (moves !== undefined) yield* moves.forget([...forgotten]);
		const moving = [...drops].filter((index) => !forgotten.has(index)).sort(byIndex);

		// First the move an earlier update could not finish (the gate above sent any other mode away): only once it is
		// made does anything else run. Failing, nothing else moves, pushes or is written, but a drop of an unfinished
		// entry itself (the way out of a finish that keeps failing). While the checkout holds an orphan, any move would take
		// it out of `HEAD`: none is made unless the drop names every one, and then the first one saves them. That move takes
		// the dropped entries too, but for an unfinished one, which the drop after it takes.
		let outcomes: ReadonlyArray<SettleOutcome>;
		let restored: RestoreResult | undefined;
		const named = orphans.every(({ shown }) => names.has(shown));
		if (moves !== undefined && !(named && (yield* moves.finish(moving, orphans)))) {
			outcomes = yield* unfinishedReport(
				run,
				{ ...file, retired: run.ledger.file().retired },
				moves,
				new Set(moving),
				forgotten,
				orphans,
				named,
			);
		} else {
			if (moves !== undefined) yield* moves.drop(moving);

			// The remote half of every other entry, each on its own: a typed failure is that entry's outcome.
			const steps = new Map<number, Step>();
			for (const index of run.ledger.live()) {
				if (drops.has(index) || index === restoring) continue;
				const entry = file.entries[index] as InFlightEntry;
				steps.set(
					index,
					yield* settleEntry(run, index).pipe(
						Effect.catch((error) =>
							Effect.succeed<Step>({ _tag: "Done", outcome: failure(shownTopic(entry, index), scrub, error) }),
						),
					),
				);
			}
			if (moves !== undefined) yield* moves.run([...steps.values()]);
			// A recorded commit neither `HEAD` nor `okf/local` holds is put back, when no move of this run rebuilt the
			// checkout (one that did, the finishing move included, gave every kept entry a new commit). One rebuild puts
			// every kept entry back. Submit's own settle step does not: submit refuses a lost commit itself.
			const still = [...steps.values()].every((step) => step._tag === "Done");
			if (moves !== undefined && options.lockHeld !== true && (options.drop ?? []).length === 0 && still) {
				const lost = run.ledger.live().find((index) => {
					const commit = run.ledger.at(index)?.localCommit ?? "";
					return commit !== "" && commit === file.entries[index]?.localCommit && !held.has(commit);
				});
				const entry = lost === undefined ? undefined : run.ledger.at(lost);
				if (lost !== undefined && entry !== undefined && invalidIndexes(job, file).size + untrusted.size === 0) {
					// Where the move would be refused anyway it is not tried, so an entry that waits keeps saying so.
					const movable = yield* refuseStrays(job, { recorded: [...recordedCommits(run.ledger.file())] }).pipe(
						Effect.as(true),
						Effect.orElseSucceed(() => false),
					);
					if (movable) yield* moves.rebuild(lost, { as: entry, from: Option.none() });
				}
			}
			// Last, into the files as this run's moves left them. Nothing else is done for that entry: landing or resolving it
			// would move the change it is about to put back.
			if (restoring >= 0) {
				restored = yield* restoreEntry(run, restoring).pipe(
					Effect.catch((error) =>
						Effect.succeed<RestoreResult>({
							outcome: failure(options.restore ?? "", scrub, error),
							saved: [],
							unapplied: [],
						}),
					),
				);
			}
			const moved = moves?.done().outcomes;
			const settled = file.entries.map((entry, index): SettleOutcome => {
				const made = moved?.get(index);
				if (made !== undefined) return made;
				if (index === restoring && restored !== undefined) return restored.outcome;
				const step = steps.get(index);
				if (step?._tag === "Done") return step.outcome;
				// Unreachable: a move step comes only from a foreground run, and every move reports for each of its entries.
				return {
					_tag: "Failed",
					topic: shownTopic(entry, index),
					operation: "checkout",
					message: "settle did not move the checkout",
				};
			});
			outcomes = [...settled, ...orphanRows(orphans, moves)];
		}
		const movedTo = moves?.done();

		// The checkout as the run left it. A HEAD that cannot be read keeps every outcome already made and is reported.
		const headRead = yield* Effect.result(git.revParse(dir, "HEAD").pipe(inCheckout));
		const head = Result.isSuccess(headRead) ? Option.some(headRead.success) : Option.none<string>();
		const unread: ReadonlyArray<SettleOutcome> = Result.isFailure(headRead)
			? [{ _tag: "Failed", topic: "", operation: "head", message: printable(scrub(failureText(headRead.failure))) }]
			: [];
		const behind = Option.isNone(head)
			? 0
			: yield* git.revList(dir, `${head.value}..${job.base}`).pipe(
					inCheckout,
					Effect.map((commits) => commits.length),
					Effect.orElseSucceed(() => 0),
				);
		const branch = yield* git.currentBranch(dir).pipe(
			inCheckout,
			Effect.orElseSucceed(() => Option.none<string>()),
		);
		return Option.some<SettleReport>({
			_tag: "Settled",
			checkout: checkout.name,
			outcomes: [...outcomes, ...misses, ...unread],
			behind,
			pinDrift: Option.isNone(head) ? false : yield* pinDriftOf(set, checkout, head.value),
			onFollowed: Option.getOrUndefined(branch) === followed,
			conflicted: run.ledger.file().conflicted.map(({ path }) => printable(path)),
			saved: [...(movedTo?.saved ?? []), ...(restored?.saved ?? [])],
			unapplied: [...(movedTo?.unapplied ?? []), ...(restored?.unapplied ?? [])],
			leftover: movedTo?.leftover ?? [],
			overwrittenGenerated: movedTo?.overwrittenGenerated ?? [],
		});
	});
