import type { GitCommandError, NotARepositoryError, UnknownRefError } from "@effected/git";
import { Git, GitRef } from "@effected/git";
import { GitHubClient, PullRequest, Repo } from "@effected/github";
import { Context, Effect, Option, Path, Result } from "effect";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import { failureText } from "../failureText.js";
import type { MountGitError } from "../mounts/plumbing.js";
import { UnknownCheckoutError } from "../mounts/run.js";
import { OBJECT_ID, inCheckout, printable } from "../submit/edits.js";
import { SubmitGitHub } from "../submit/github.js";
import type { InFlightEntry, InFlightFile, InFlightRecordError } from "../submit/inflight.js";
import { InFlightRecord } from "../submit/inflight.js";
import { withCheckoutLock } from "../submit/lock.js";
import type { SubmitPolicy } from "../submit/policy.js";
import { SubmitRefusal, policyOf } from "../submit/policy.js";
import { NOT_CANDIDATE, checkoutOrigin, followedOf, githubSession, scrubber } from "../submit/preflight.js";
import { LOCAL_BRANCH } from "../submit/publish.js";
import { githubRepoRef } from "../submit/rules.js";
import type { Signing } from "../submit/signing.js";
import { resolveSigning } from "../submit/signing.js";
import type { SettleJob } from "./change.js";
import { fetchTip } from "./change.js";
import type { SettleRun, Step } from "./entry.js";
import { invalidIndexes, recordedCommits, refusalReason, settleEntry, shownPr, shownTopic } from "./entry.js";
import { makeLedger } from "./ledger.js";
import type { CheckoutMoves } from "./moves.js";
import { checkoutMoves } from "./moves.js";
import type { SettleOptions, SettleOutcome, SettleRefusalCode, SettleReport } from "./outcome.js";
import { REASONS } from "./outcome.js";
import { goneBuilt, heldBy, readAdoption, readHeld, splitRetired, untrustedIndexes } from "./trust.js";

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
 * Settle the in-flight pull requests of writable mounted checkouts: read each one's state, and do what it calls for
 * as far as `options.mode` allows.
 *
 * @remarks
 * A run with `drop` set is refused before anything else unless it names exactly one checkout (a single `Refused`
 * report, `drop-needs-one-checkout`, checkout `""`), and unless it is a foreground run (`drop-needs-foreground`).
 *
 * Per checkout, never failing the run for one checkout: the policy (`policyOf`; with no names a checkout that is not a
 * candidate is skipped), the checkout's own gates (its git config against the allow-list, its origin as written, a
 * local origin, an operation in progress); then the in-flight record, read offline, and a checkout with nothing in
 * flight yields no report and makes no network call. Then a GitHub repository and a token (else `Refused` with
 * submit's code), the checkout's lock in every mode (`Busy` when another run holds it; not taken when `lockHeld`),
 * the record read again, the followed branch fetched into `refs/remotes/origin/<followed>` and read by that full ref
 * as the base. A local commit okfit made and a stopped run never recorded is recorded next; several for one entry are a
 * `Failed` `adopt` outcome, and nothing else is done. A foreground run then drops the `drop` entries first; a `drop`
 * name that matches no entry is a `Failed` outcome (`drop`, topic `""`) after the entries'. Each other entry is settled by its pull request's state
 * ({@link SettleOutcome}); its typed failure is its `Failed` outcome and the other entries still run. A foreground run
 * then makes the checkout moves (Land, Withdraw, Resolve), one switch each. The report carries one outcome per entry,
 * in record order.
 *
 * Fails only with `UnknownCheckoutError`, for a name the set does not declare, before anything runs.
 *
 * @public
 */
export const settleCheckouts = Effect.fn("Settle.settleCheckouts")(function* (set: BundleSet, options: SettleOptions) {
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
	const wanted = new Set(options.names);
	const named = options.names.length > 0;
	const selected = named ? set.checkouts.filter((entry) => wanted.has(entry.name)) : set.checkouts;

	const git = yield* Git;
	const record = yield* InFlightRecord;
	const access = yield* SubmitGitHub;
	const scope = yield* Effect.scope;

	// One token and one client per run, asked for by the first checkout that needs them.
	const session = githubSession(options.token ?? Option.none(), access, scope);
	const tokenValue = session.tokenValue;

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
			const offline = yield* record.read(gitDir);
			if (offline.entries.length === 0) return nothingInFlight(name, options);
			if (Result.isFailure(decided)) return refused(decided.failure.code, decided.failure.message);
			if (Result.isFailure(origin)) {
				const error = origin.failure;
				return error instanceof SubmitRefusal
					? refused(error.code, printable(scrub(error.message)))
					: yield* Effect.fail(error);
			}
			const policy = decided.success;
			const url = origin.success;
			const repo = githubRepoRef(checkout.repo);
			if (Option.isNone(repo)) {
				return refused("not-github", `${checkout.repo} is not on github.com, so settle has no pull request to read`);
			}
			const resolved = yield* session.token;
			if (Result.isFailure(resolved)) return refused("no-token", resolved.failure.message);
			const context = yield* session.services(resolved.success);

			const body = settleLocked(set, checkout, { dir, gitDir, url, policy, options, scrub }).pipe(
				Effect.provideService(PullRequest, Context.get(context, PullRequest)),
				Effect.provideService(GitHubClient, Context.get(context, GitHubClient)),
				Repo.provide(repo.value),
			);
			const locked =
				options.lockHeld === true
					? body
					: withCheckoutLock(gitDir, body).pipe(
							Effect.catchTag("CheckoutBusy", () =>
								Effect.succeed(Option.some<SettleReport>({ _tag: "Busy", checkout: name })),
							),
						);
			return yield* locked;
		}).pipe(
			Effect.catch((error) =>
				Effect.succeed(
					Option.some<SettleReport>(
						settledFailure(checkout.name, failure("", scrubber(checkout.real ?? checkout.path, tokenValue), error)),
					),
				),
			),
		);

	const reports = yield* Effect.forEach(selected, settleOne);
	return reports.flatMap((report) => Option.toArray(report));
}, Effect.scoped);

/** A `drop` name that matched no entry: reported, never echoed. */
const dropMiss = (): SettleOutcome => ({ _tag: "Failed", topic: "", operation: "drop", message: REASONS.dropMiss });

/**
 * A checkout with nothing in flight: no report, and no network call; under a `drop` (one named checkout), each name
 * is a miss.
 */
const nothingInFlight = (checkout: string, options: SettleOptions): Option.Option<SettleReport> => {
	const names = options.drop ?? [];
	return names.length === 0 ? Option.none() : Option.some(settledWith(checkout, names.map(dropMiss)));
};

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
 * whole change the pull request holds), else, when that cannot be read, from the retired commit, and the entry and its retired commit leave the
 * record; when the drop names every unfinished entry the other dropped entries go in the same move, since nothing is
 * then left to finish, and otherwise they wait for a finish that succeeds. Each unfinished entry not dropped is
 * `NeedsResolution` `unfinished` (whose `next` is `drop`); every other entry not dropped is `NeedsResolution` with its
 * reason when it is invalid or its commit is not trusted, else `Failed` `finish`. The failed move's own
 * outcomes (its real operation and diagnostic message) follow as checkout-level `Failed`, or one `finish` failure when the move could not be planned.
 * The entries in `forgotten` were dropped, or failed to be, before the finish: they keep that outcome and are not in `drops`.
 */
const unfinishedReport = (
	run: Pick<SettleRun, "job" | "untrusted">,
	file: InFlightFile,
	moves: CheckoutMoves,
	drops: ReadonlySet<number>,
	forgotten: ReadonlySet<number>,
) =>
	Effect.gen(function* () {
		const retiredOf = new Map(file.retired.map((item) => [item.topic, item.commit]));
		const unfinished = file.entries.flatMap((entry, index) =>
			entry.localCommit === "" && retiredOf.has(entry.topic) ? [index] : [],
		);
		const causes = new Map([...moves.done().outcomes].filter(([index]) => !forgotten.has(index)));
		const own = [...drops].filter((index) => unfinished.includes(index));
		if (own.length > 0) {
			const every = unfinished.every((index) => drops.has(index));
			const sources = new Map(
				own.map((index) => {
					const entry = file.entries[index] as InFlightEntry;
					const pushed = Option.getOrUndefined(Option.filter(entry.pushedCommit, (commit) => OBJECT_ID.test(commit)));
					const retired = retiredOf.get(entry.topic) as string;
					return [index, pushed === undefined ? [retired] : [pushed, retired]] as const;
				}),
			);
			yield* moves.drop((every ? [...drops] : own).sort(byIndex), sources);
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
		return [
			...perEntry,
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
		if (read.entries.length === 0) return nothingInFlight(checkout.name, options);
		const fail = (operation: string, message: string) =>
			Option.some(settledFailure(checkout.name, { _tag: "Failed", topic: "", operation, message }));
		if (options.mode === "foreground" && read.conflicted.length > 0) yield* clearUnmerged(dir, read);
		// Which recorded commits the checkout still holds: a git failure here fails the run, and nothing is pruned.
		const recordedHeld = yield* readHeld({ checkout, dir }, read);
		const split = splitRetired(read, recordedHeld);
		// Such a retired commit means an update pushed and its checkout move did not finish: nothing else may happen to the
		// checkout until a foreground run finishes it, so any other mode reports that and touches nothing (no fetch, no
		// push, no record write).
		if (split.unfinished.length + split.orphans.length > 0 && options.mode !== "foreground") {
			return Option.some(
				settledWith(
					checkout.name,
					read.entries.map(
						(entry, index): SettleOutcome => ({
							_tag: "NeedsForeground",
							topic: shownTopic(entry, index),
							pr: shownPr(entry),
							action: "finish",
						}),
					),
				),
			);
		}

		const followed = yield* followedOf(checkout, dir, url);
		if (followed === "" || !GitRef.isBranchName(followed)) {
			return fail("follow-state", "the checkout follows no branch okfit can name");
		}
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
			split.orphans.map((item) => item.commit),
			job.base,
		);
		// So does a rebuilt commit's id the checkout no longer holds. The branch is read only when there are ids to judge,
		// and a read that fails fails the run.
		const onLocal =
			file.built.length > 0 && Option.contains(yield* git.currentBranch(dir).pipe(inCheckout), LOCAL_BRANCH);
		yield* run.ledger.prune({
			retired: [...split.gone, ...split.orphans.filter((item) => inBase.has(item.commit))],
			built: goneBuilt(file, held, { onLocal, unfinished: split.unfinished.length > 0 }),
		});
		// The commits the record names include the ones a submit retired that HEAD may still hold.
		const moves =
			options.mode === "foreground"
				? checkoutMoves(run, recordedCommits(file), new Set([...invalidIndexes(job, file), ...untrusted]))
				: undefined;

		// Drops are matched first: a topic matched exactly, or `#<n>` (by position, from 1) for an entry whose topic is
		// not a topic. A name that matches nothing is reported, never echoed.
		const matchesOf = (name: string) =>
			file.entries.flatMap((entry, index) => (shownTopic(entry, index) === name ? [index] : []));
		const drops = new Set((options.drop ?? []).flatMap(matchesOf));
		const missed = (options.drop ?? []).filter((name) => matchesOf(name).length === 0).length;
		const misses = Array.from({ length: missed }, dropMiss);

		// A dropped entry whose commit the checkout does not hold leaves the record with no checkout move, so neither a
		// stray commit nor a finish that fails holds it back. Unless `HEAD` may hold a rebuilt copy of one: then only a move
		// takes that copy out of the checkout.
		const locals = new Set(file.entries.map((entry) => entry.localCommit));
		const copyHeld = file.built.some((commit) => held.has(commit) && !locals.has(commit));
		const isLoose = (index: number) => {
			const local = file.entries[index]?.localCommit ?? "";
			return local !== "" && !held.has(local);
		};
		const forgotten = new Set(moves === undefined || copyHeld ? [] : [...drops].filter(isLoose).sort(byIndex));
		if (moves !== undefined) yield* moves.forget([...forgotten]);
		const moving = new Set([...drops].filter((index) => !forgotten.has(index)));

		// First the move an earlier update could not finish (the gate above sent any other mode away): only once it is
		// made does anything else run. Failing, nothing else moves, pushes or is written, but a drop of an unfinished
		// entry itself (the way out of a finish that keeps failing).
		let outcomes: ReadonlyArray<SettleOutcome>;
		if (moves !== undefined && !(yield* moves.finish())) {
			outcomes = yield* unfinishedReport(
				run,
				{ ...file, retired: run.ledger.file().retired },
				moves,
				moving,
				forgotten,
			);
		} else {
			if (moves !== undefined) yield* moves.drop([...moving].sort(byIndex));

			// The remote half of every other entry, each on its own: a typed failure is that entry's outcome.
			const steps = new Map<number, Step>();
			for (const index of run.ledger.live()) {
				if (drops.has(index)) continue;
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
			const moved = moves?.done().outcomes;
			outcomes = file.entries.map((entry, index): SettleOutcome => {
				const made = moved?.get(index);
				if (made !== undefined) return made;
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
			saved: movedTo?.saved ?? [],
			unapplied: movedTo?.unapplied ?? [],
			leftover: movedTo?.leftover ?? [],
			overwrittenGenerated: movedTo?.overwrittenGenerated ?? [],
		});
	});
