import { Git, GitCommandError, NonFastForwardError } from "@effected/git";
import { GitHubClient, PullRequest, Repo } from "@effected/github";
import type { Redacted } from "effect";
import { Context, DateTime, Effect, Option, Path, Result } from "effect";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import { failureText } from "../failureText.js";
import { joinHistory } from "../mounts/history.js";
import { MountGitError } from "../mounts/plumbing.js";
import { UnknownCheckoutError } from "../mounts/run.js";
import { refusedRepositoryKeys } from "../provenance/RepositoryGit.js";
import type { SettleJob } from "../settle/change.js";
import type { ReportedBackups } from "../settle/checkout.js";
import { finishReported } from "../settle/checkout.js";
import { invalidReason, recordedCommits } from "../settle/entry.js";
import type { SettleReport } from "../settle/outcome.js";
import { REASONS } from "../settle/outcome.js";
import { cleanTip, comesBack, inFlightCommits, latestLocal, retiredLeft, shownCommits } from "../settle/trust.js";
import type { CheckoutEdits } from "./edits.js";
import { ReplayConflict, collectEdits, printable, inCheckout as untrusted, untrustedConfigMessage } from "./edits.js";
import { followedOffline } from "./followed.js";
import type { PullRequestStanding } from "./github.js";
import { SubmitGitHub, classify, isPublicRepository } from "./github.js";
import type { ConflictedPath, InFlightEntry, InFlightFile, RetiredCommit } from "./inflight.js";
import { InFlightRecord, shownTopic } from "./inflight.js";
import { clearReplayLeftovers } from "./leftoverTrees.js";
import { withCheckoutLock } from "./lock.js";
import { recordedConflicts } from "./markers.js";
import type { SubmitPolicy } from "./policy.js";
import { LOCAL_BRANCH, NOT_CANDIDATE, SubmitRefusal, isTopic, matchesNeedsApproval, policyOf } from "./policy.js";
import { LOCAL_REMOTE_MESSAGE, checkoutOrigin, followedOf, githubSession, scrubber } from "./preflight.js";
import type { Publish } from "./publish.js";
import {
	SubmitInvalid,
	SubmitNothing,
	moveCheckout,
	publishPullRequest,
	publishPush,
	snapshotEdits,
} from "./publish.js";
import { githubRepoRef, readRules } from "./rules.js";
import type { SubmitSettled } from "./settleStep.js";
import { NOTHING_SETTLED, settleFirst, settledBy, stoppedMoveMessage, unsettledMessage } from "./settleStep.js";
import { resolveSigning } from "./signing.js";
import { unrecordedIn, updateMarked } from "./update.js";
import type { TreeVerdict } from "./verifyTree.js";

/**
 * What `submitCheckouts` asks for.
 *
 * @public
 */
export interface SubmitOptions {
	/** The checkouts to submit; empty means every managed, writable, present one that has edits. */
	readonly names: ReadonlyArray<string>;
	/** A kebab slug: fills `{topic}` in the branch pattern. Optional (empty) with `check`. */
	readonly topic: string;
	/** The commit subject and the pull request title, also when the submit updates a pull request. */
	readonly title: string;
	readonly body: Option.Option<string>;
	/** Run only the local checks and say what a submit would do: no network, no write. */
	readonly check: boolean;
	/**
	 * The user has checked the files a `change-incomplete` refusal named, and their change may leave the pull request.
	 * Only an update of an entry settle marked reads it. Default false.
	 */
	readonly confirmRemoved?: boolean;
	/** A token to use before `GH_TOKEN`, `GITHUB_TOKEN` and `gh auth token`. */
	readonly token: Option.Option<Redacted.Redacted<string>>;
}

/**
 * What happened to one checkout.
 *
 * @remarks
 * `Submitted` with `pr` none and `pushed` empty is a `check` run's "would submit", or a push-flow submit (`pushed` is
 * then the commit). `checkoutMoved` says whether the checkout now holds the submitted change as a commit (`okf/local`
 * for a pull request; a fast-forward for a push). `Held.behind` is the pull request the change waits for. `settled`,
 * on any outcome, is what the settle step a submit runs first did to the checkout (it lands merged and withdraws closed
 * pull requests), with the conflict paths the submit dropped as outside the checkout: absent when there is nothing to
 * report.
 *
 * @public
 */
export type SubmitOutcome = SubmitOutcomeOf & { readonly settled?: SubmitSettled };

/**
 * The outcome kinds of {@link SubmitOutcome}, before the settle step's `settled`.
 *
 * @public
 */
export type SubmitOutcomeOf =
	| {
			readonly _tag: "Submitted";
			readonly checkout: string;
			readonly pr: Option.Option<{ readonly number: number; readonly url: string }>;
			readonly pushed: string;
			readonly waitingOnApproval: boolean;
			/** The branch pushed (pull-request flow) or pushed to (push flow); empty for a `check` run. */
			readonly branch: string;
			/** The checkout-relative paths carried. */
			readonly paths: ReadonlyArray<string>;
			/** The changed paths outside every bundle the consumer may write: left in place, never carried. */
			readonly notCarried: ReadonlyArray<string>;
			readonly checkoutMoved: boolean;
			/**
			 * The paths outside the carried ones the move would have destroyed, so the checkout was left as it is: a tracked
			 * change, or a file or directory the filesystem finds where the target writes. Empty when it moved, or stayed
			 * for another reason. The submitted edits are then still working changes in the checkout.
			 */
			readonly keptBy: ReadonlyArray<string>;
			/**
			 * The generated `index.md` and `log.md` files whose local content the move replaced with the regenerated ones
			 * (a hand edit, or a local copy the target's differs from). Empty when nothing local was replaced.
			 */
			readonly overwrittenGenerated: ReadonlyArray<string>;
	  }
	| {
			readonly _tag: "AlreadyOpen";
			readonly checkout: string;
			readonly pr: number;
			/**
			 * Present when settle marked the submit's own entry needs-resolution and there is nothing to push for it: its
			 * topic, which the user may give up with a settle's `--drop`.
			 */
			readonly dropTopic?: string;
			/**
			 * Present beside `dropTopic` when `HEAD`, on any branch, or `okf/local` holds commits okfit did not record, which
			 * may be the resolution itself, or when `HEAD` lost the recorded commit of the change and the checkout has, or may
			 * have, uncommitted changes: okfit's own sentence saying which and what to do so that an update carries them.
			 */
			readonly unrecorded?: string;
	  }
	| {
			readonly _tag: "Held";
			readonly checkout: string;
			readonly behind: number;
			/**
			 * Present when the change waits behind an entry settle marked needs-resolution: that entry's topic, which a
			 * submit of the same topic resolves. Absent for every other hold.
			 */
			readonly resolveTopic?: string;
	  }
	| {
			readonly _tag: "Updated";
			readonly checkout: string;
			/** The pull request updated: the one settle marked needs-resolution, its number unchanged. */
			readonly pr: number;
			readonly branch: string;
			/** The checkout-relative paths of the working edits the update carried. */
			readonly paths: ReadonlyArray<string>;
			/** Whether the checkout now holds the updated change as one local commit; `false` when it was left as it is. */
			readonly checkoutMoved: boolean;
			/**
			 * Present when the checkout was left as it is and no settle finishes its move, since the change was never a local
			 * commit there: the submitted edits stay working changes until the pull request is merged. Absent, with
			 * `checkoutMoved` false, when the next foreground settle finishes the move.
			 */
			readonly editsStay?: true;
			/**
			 * Present when GitHub refused the pull request's new title or did not answer in time (it may still have taken
			 * it). The pushed commit has the title.
			 */
			readonly titleKept?: true;
			/**
			 * Present when `confirmRemoved` let a part of the pull request's change leave it: every file whose change did.
			 */
			readonly removed?: ReadonlyArray<string>;
	  }
	| {
			readonly _tag: "NothingToSubmit";
			readonly checkout: string;
			/** Changed paths a submit never carries (outside every bundle the consumer may write), left in place. */
			readonly notCarried: ReadonlyArray<string>;
			/**
			 * The followed branch already holds the checkout's edits (an earlier submit merged while the checkout kept
			 * them): the branch, and the paths whose edits are still working changes there, to discard.
			 */
			readonly alreadyOn: Option.Option<{ readonly branch: string; readonly paths: ReadonlyArray<string> }>;
			/**
			 * Present when settle marked the submit's own entry needs-resolution and its update changes nothing: its topic,
			 * which the user may give up with a settle's `--drop`.
			 */
			readonly dropTopic?: string;
	  }
	| {
			readonly _tag: "Refused";
			readonly checkout: string;
			readonly code: SubmitRefusal["code"];
			readonly message: string;
	  }
	| { readonly _tag: "Conflict"; readonly checkout: string; readonly paths: ReadonlyArray<string> }
	| { readonly _tag: "Invalid"; readonly checkout: string; readonly verdict: TreeVerdict }
	| { readonly _tag: "Failed"; readonly checkout: string; readonly operation: string; readonly message: string };

/** A stopped preflight: an outcome to report as it is. */
class Stop {
	constructor(readonly outcome: SubmitOutcome) {}
}

const stop = (outcome: SubmitOutcome) => Effect.fail(new Stop(outcome));

const refused = (checkout: string, code: SubmitRefusal["code"], message: string) =>
	stop({ _tag: "Refused", checkout, code, message });

/** The in-flight entries with their pull request's standing, merged and closed ones included. */
const refresh = (entries: ReadonlyArray<InFlightEntry>) =>
	Effect.gen(function* () {
		const pulls = yield* PullRequest;
		return yield* Effect.forEach(entries, (entry) =>
			Effect.gen(function* () {
				if (Option.isSome(entry.pr)) {
					const [pullRequest, mergeState] = yield* Effect.all([
						pulls.get(entry.pr.value),
						pulls.mergeState(entry.pr.value),
					]);
					return { entry, standing: classify({ pullRequest, mergeState }) };
				}
				// No number recorded: the open pull request from its branch, if any; none open counts as closed.
				const open = yield* pulls.listMergeStates({ head: entry.branch });
				const first = open[0];
				return {
					entry: first === undefined ? entry : { ...entry, pr: Option.some(first.pullRequest.number) },
					standing: first === undefined ? ("closed" as PullRequestStanding) : classify(first),
				};
			}),
		);
	});

const overlaps = (paths: ReadonlyArray<string>, entry: InFlightEntry): boolean =>
	paths.some((path) => entry.paths.includes(path));

const prNumber = (entry: InFlightEntry): number => Option.getOrElse(entry.pr, () => 0);

/**
 * The one-pull-request-in-flight rule over the open entries: the same topic, an entry settle marked needs-resolution, a
 * pull request moving without a human, or an approval-waiting one sharing a path holds the change. `None` lets it go
 * out.
 */
const holdFor = (
	open: ReadonlyArray<{ readonly entry: InFlightEntry; readonly standing: PullRequestStanding }>,
	paths: ReadonlyArray<string>,
	topic: string,
): Option.Option<InFlightEntry> => {
	const same = open.find(({ entry }) => entry.topic === topic);
	if (same !== undefined) return Option.some(same.entry);
	// An entry settle marked waits for the agent to resolve it under its own topic: nothing else goes out before.
	const marked = open.find(({ entry }) => entry.state === "needs-resolution");
	if (marked !== undefined) return Option.some(marked.entry);
	const moving = open.find(({ standing }) => standing !== "awaiting-approval");
	if (moving !== undefined) return Option.some(moving.entry);
	return Option.fromNullishOr(open.find(({ entry }) => overlaps(paths, entry))?.entry);
};

/** A `Held` outcome's `resolveTopic`: the topic of a marked entry of another topic it waits behind, when it is a topic. */
const resolveTopicOf = (hold: InFlightEntry, topic: string): { readonly resolveTopic?: string } =>
	hold.state === "needs-resolution" && hold.topic !== topic && isTopic(hold.topic) ? { resolveTopic: hold.topic } : {};

/** `dropTopic` for a submit with nothing to push whose own entry settle marked: what the user may give up. */
const dropTopicOf = (entry: InFlightEntry): { readonly dropTopic?: string } =>
	entry.state === "needs-resolution" && isTopic(entry.topic) ? { dropTopic: entry.topic } : {};

const BUSY_MESSAGE = "another okfit run holds this checkout; run okfit bundles submit again once it is done";

/**
 * What a check adds to `REASONS.orphanCommit`: the settle step of a real submit fetches first, and removes from the
 * record a commit the followed branch already holds.
 *
 * @internal
 */
export const ORPHAN_UNFETCHED =
	"this check did not fetch, so a submit goes through if the followed branch already holds that commit";

/**
 * Whether the checkout sits on `okf/local`, or why a submit must not start (`refusal`). Every in-flight change recorded
 * as a local commit must still be an ancestor of `HEAD`, whichever branch the checkout is on (a reset of `okf/local`
 * drops one); off `okf/local` any recorded one refuses, since the move would reset that branch; and an `okf/local`
 * holding commits beyond `origin/<followed>` is never reset, nor is a `HEAD` off `okf/local` (detached or on a named
 * branch) that holds commits beyond it: the move would orphan them. An entry whose `localCommit` is empty was never
 * moved into the checkout (its edits are still working changes there), so it does not count; a commit okfit retired
 * (`retired`) counts as recorded for the move off `okf/local`. With `known` (every commit the record names) a commit
 * `HEAD` holds on `okf/local` beyond `origin/<followed>` that is not in it refuses too: a new submit would build on it.
 * An update leaves `known` out, since it has looked for those itself (`unrecordedIn`): only when that could not be read
 * does it get here with one, and the refusal then never says to drop it or to delete `okf/local` with it.
 * `shown` is the checkout as the hint prints it, relative to the project.
 *
 * A foreground settle puts back every recorded commit the checkout lost, so a refusal may send the user through one. It
 * puts back none while an entry is invalid or names a lost commit that is not okfit's own: the refusal then says to drop
 * those first.
 */
const localState = (
	job: SettleJob,
	live: ReadonlyArray<InFlightEntry>,
	shown: string,
	retired: ReadonlyArray<RetiredCommit>,
	known?: ReadonlySet<string>,
) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const { dir, followed } = job;
		const current = yield* git.currentBranch(dir);
		const on = Option.getOrUndefined(current) === LOCAL_BRANCH;
		const back = `return to it with git -C ${shown} switch ${LOCAL_BRANCH}`;
		const refuse = (message: string) => ({ on, refusal: Option.some(message) });
		const unread = `could not tell whether HEAD holds commits beyond origin/${followed}, so the checkout is not moved; fetch origin, then submit again`;
		/** The commits `HEAD` holds beyond `origin/<followed>`; undefined when they cannot be read. */
		const beyondOrigin = git
			.revList(dir, `refs/remotes/origin/${followed}..HEAD`)
			.pipe(Effect.orElseSucceed(() => undefined));
		const recorded = live.filter((entry) => entry.localCommit !== "");
		const settle = `okfit bundles settle ${printable(job.checkout.name)}`;
		/** The settle that puts lost commits back, after the drop of what would keep it from that. `blockers` by index. */
		const settleBack = (blockers: ReadonlySet<number>, what: string, then = "submit again") => {
			const drops = [...blockers].map((index) => {
				const topic = shownTopic(live[index] as InFlightEntry, index);
				return ` --drop ${topic.startsWith("#") ? `'${topic}'` : topic}`;
			});
			const first = drops.length === 0 ? "" : `drop what no settle puts back with ${settle}${drops.join("")}, `;
			return `${first}run ${settle}${what}, then ${then}`;
		};
		/**
		 * The entries that keep a settle from putting anything back. `held` are those whose commit the checkout still has
		 * when that settle runs, which settle trusts whoever made it: none once the way out deletes `okf/local`.
		 */
		const readBlockers = (held: ReadonlySet<InFlightEntry> = new Set()) =>
			Effect.gen(function* () {
				const blockers = new Set<number>();
				for (const [index, entry] of live.entries()) {
					const invalid = Option.isSome(invalidReason(job, entry));
					const loose = entry.localCommit !== "" && !held.has(entry);
					if (invalid || (loose && !(yield* comesBack(dir, entry)))) blockers.add(index);
				}
				return blockers;
			});
		const head = yield* git.revParse(dir, "HEAD");
		const lost: Array<InFlightEntry> = [];
		for (const entry of recorded) {
			const base = yield* git
				.mergeBaseOption(dir, entry.localCommit, head)
				.pipe(Effect.orElseSucceed(() => Option.none<string>()));
			if (Option.getOrUndefined(base) !== entry.localCommit) lost.push(entry);
		}
		if (lost.length > 0) {
			const found = `HEAD no longer holds the local commit of ${lost.map((entry) => `${entry.branch} (${entry.localCommit.slice(0, 12)})`).join(", ")}, still in flight`;
			if (!on && (yield* git.refExists(dir, `refs/heads/${LOCAL_BRANCH}`))) return refuse(`${found}; ${back}`);
			const recordedIds = new Set([
				...recorded.map((entry) => entry.localCommit),
				...retired.map((item) => item.commit),
			]);
			const beyond = yield* beyondOrigin;
			// Unknown is not "none": a settle moves nothing over a commit of the user's, so it could not be promised to work.
			if (beyond === undefined) return refuse(`${found}; ${unread}`);
			const own = beyond.filter((commit) => !recordedIds.has(commit));
			// An update never sends the user on without a commit that may be the pull request's own change.
			const bring =
				known === undefined && own.length > 0
					? "bring what the saved commits change back into the files and submit again"
					: undefined;
			const saveOwn = `save the commits HEAD holds beyond origin/${followed} on a branch of your own, `;
			// Only on okf/local with nothing to save does the settle run over the checkout as it is.
			const stays = on && own.length === 0;
			const blockers = yield* readBlockers(new Set(stays ? recorded.filter((entry) => !lost.includes(entry)) : []));
			// Once every lost entry is dropped there is nothing left for that settle to put back.
			const returns = lost.some((entry) => !blockers.has(live.indexOf(entry)));
			const settleAgain = settleBack(blockers, returns ? ", which puts back what the checkout lost" : "", bring);
			if (on) {
				// A settle moves nothing over a commit okfit did not record, so those are saved and okf/local goes first.
				const clear = own.length > 0 ? `${saveOwn}switch to the followed branch, delete ${LOCAL_BRANCH}, ` : "";
				return refuse(`${found}; ${clear}${settleAgain}`);
			}
			// The branch is gone, so there is nothing to return to: a settle makes it again, but only from the followed
			// branch, holding no commit okfit did not record.
			const branch = Option.getOrUndefined(current);
			const save = own.length > 0 && (branch === undefined || branch === followed) ? saveOwn : "";
			const stand =
				branch !== followed
					? "switch to the followed branch, "
					: save === ""
						? ""
						: "put the followed branch back to its origin, ";
			return refuse(`${found}; ${save}${stand}${settleAgain}`);
		}
		if (on) {
			if (known === undefined) return { on, refusal: Option.none<string>() };
			const beyond = yield* beyondOrigin;
			if (beyond === undefined) return refuse(unread);
			const strays = beyond.filter((commit) => !known.has(commit));
			if (strays.length > 0) {
				const found = `HEAD holds commits okfit did not record (${shownCommits(strays)}), and a submit would build on them; save them on a branch of your own`;
				// Deleting okf/local takes the commits of the changes still in flight out of the checkout, which the next submit
				// refuses. So going back to a recorded one is offered when it holds all of them and none okfit did not record;
				// else the settle after the deletion puts them back.
				const inFlight = [...live.entries()].filter(([, { localCommit }]) => beyond.includes(localCommit));
				const must = inFlight.map(([, { localCommit }]) => localCommit);
				const latest = latestLocal(recorded);
				const tips = latest === undefined ? [] : [latest, ...must];
				const tip = yield* cleanTip(dir, `refs/remotes/origin/${followed}`, tips, known, must);
				if (Option.isSome(tip)) {
					return refuse(
						`${found}, go back to the commit okfit recorded with git -C ${shown} reset --keep ${tip.value.slice(0, 12)}, then submit again`,
					);
				}
				// With nothing in flight there, there is nothing to put back.
				const blockers = inFlight.length === 0 ? new Set<number>() : yield* readBlockers();
				const returning = inFlight
					.filter(([index]) => !blockers.has(index))
					.map(([index, entry]) => ({ shown: shownTopic(entry, index), commit: entry.localCommit }));
				const what = returning.length === 0 ? "" : `, which puts back ${inFlightCommits(returning)}`;
				return refuse(`${found}, switch to the followed branch, delete ${LOCAL_BRANCH}, ${settleBack(blockers, what)}`);
			}
			return { on, refusal: Option.none<string>() };
		}
		// A commit okfit retired counts as recorded too: a move off okf/local would reset the branch that holds it.
		if (recorded.length + retired.length > 0) {
			return refuse(
				`the checkout left ${LOCAL_BRANCH}, where ${recorded.length + retired.length} in-flight change(s) are recorded; ${back}`,
			);
		}
		// Off okf/local the move resets that branch onto the new change, so a commit HEAD holds beyond origin/<followed>
		// (detached or on a named branch) would be left reachable only from the reflog. No recorded commit is left to
		// exclude here: any recorded one refused above.
		const unpublished = yield* beyondOrigin;
		if (unpublished === undefined) return refuse(unread);
		if (unpublished.length > 0) {
			const named = unpublished.slice(0, 5).map((sha) => sha.slice(0, 12));
			const listed = `${named.join(", ")}${unpublished.length > named.length ? ", ..." : ""}`;
			// For an update they may be the pull request's own change, which a push elsewhere or a drop would take out of it.
			const way =
				known === undefined
					? `keep them on a branch of your own, put the checkout back to origin/${followed}, bring what they change back into the files and submit again`
					: "push them or drop them, then submit again";
			return refuse(
				`HEAD holds ${unpublished.length} commit(s) not on origin/${followed} (${listed}), which moving the checkout to ${LOCAL_BRANCH} would orphan; ${way}`,
			);
		}
		if (yield* git.refExists(dir, `refs/heads/${LOCAL_BRANCH}`)) {
			const beyond = yield* git
				.revList(dir, `refs/remotes/origin/${followed}..refs/heads/${LOCAL_BRANCH}`)
				.pipe(Effect.orElseSucceed(() => ["unknown"]));
			if (beyond.length > 0) {
				// An update never offers the deletion: they may be the pull request's own change, on no other branch.
				return refuse(
					known === undefined
						? `${LOCAL_BRANCH} holds commits beyond origin/${followed}, which may be the pull request's own change, and the checkout is not on it; ${back}, then submit again`
						: `${LOCAL_BRANCH} holds commits beyond origin/${followed} and the checkout is not on it; ${back}, or delete ${LOCAL_BRANCH}`,
				);
			}
		}
		return { on, refusal: Option.none<string>() };
	}).pipe(untrusted);

/** The outcome for a failure that got past the preflight: a typed error of a step, never a defect. */
const outcomeOf = (
	checkout: string,
	scrub: (text: string) => string,
	error: unknown,
	notCarried: ReadonlyArray<string>,
): SubmitOutcome => {
	if (error instanceof Stop) return error.outcome;
	if (error instanceof SubmitNothing) {
		return {
			_tag: "NothingToSubmit",
			checkout,
			notCarried,
			alreadyOn: Option.some({ branch: error.branch, paths: error.paths }),
		};
	}
	if (error instanceof SubmitRefusal)
		return { _tag: "Refused", checkout, code: error.code, message: scrub(error.message) };
	if (error instanceof SubmitInvalid) return { _tag: "Invalid", checkout, verdict: error.verdict };
	if (error instanceof ReplayConflict) {
		return error.paths.length > 0
			? { _tag: "Conflict", checkout, paths: error.paths }
			: { _tag: "Failed", checkout, operation: "replay", message: scrub(error.message) };
	}
	if (error instanceof NonFastForwardError) return { _tag: "Conflict", checkout, paths: [] };
	if (error instanceof MountGitError && error.operation === "untrusted-config") {
		return { _tag: "Refused", checkout, code: "untrusted-config", message: scrub(error.message) };
	}
	// The kit's untrusted mode refusing a step on its own: the config it will not run under (key names only, never
	// values), a push whose destination git resolves to this machine, or a work tree moved away from the checkout.
	if (error instanceof GitCommandError && error.kind === "refused") {
		if (error.reason === "repository-config") {
			return {
				_tag: "Refused",
				checkout,
				code: "untrusted-config",
				message: scrub(untrustedConfigMessage(refusedRepositoryKeys(error) ?? [])),
			};
		}
		if (error.reason === "repository-local-remote") {
			return { _tag: "Refused", checkout, code: "local-remote", message: LOCAL_REMOTE_MESSAGE };
		}
		if (error.reason === "work-tree-moved") {
			return { _tag: "Failed", checkout, operation: "work-tree-moved", message: scrub(failureText(error)) };
		}
	}
	const tagged = error as { readonly _tag?: unknown; readonly operation?: unknown; readonly message?: unknown };
	return {
		_tag: "Failed",
		checkout,
		operation: String(error instanceof MountGitError ? tagged.operation : (tagged._tag ?? "unknown")),
		message: scrub(error instanceof Error ? failureText(error) : String(tagged.message ?? error)),
	};
};

/**
 * Submit the finished edits of writable mounted checkouts to their knowledge repositories: one pull request per
 * checkout (or a direct push, per its `[contribute] flow`), each built off to the side and never by moving the
 * checkout mid-flight.
 *
 * @remarks
 * Per checkout, in order, and never failing the run for one checkout: the policy (`policyOf`); the checkout's own git
 * config against the mount allow-list; its `origin` as written against the declared repository; no operation in
 * progress; its edits (`collectEdits`; none is `NothingToSubmit`, or `AlreadyOpen` when an in-flight entry has the
 * same topic); signing (`resolveSigning`); then, unless `check`, the checkout's lock (`withCheckoutLock`; held by
 * another run is `Refused` `busy`) for the rest of the run: the token, the live rules (a mismatch refuses); for a
 * pull-request checkout with anything in flight, a foreground settle of it (`settleCheckouts`, which lands merged and
 * withdraws closed entries) and its edits read again; the record's conflicted paths (one still holding more marker lines
 * than its baseline is `Refused` `unresolved-conflict`, a resolved one leaves the list, and one that leads out
 * of the checkout refuses too while git tracks it or an entry waits for it, and otherwise leaves the list and is named
 * in `settled.outside`); the in-flight record refreshed
 * against GitHub (an entry still merged or closed is `Refused` `unsettled`: only settle removes an entry), the
 * one-in-flight rule (`Held`; an entry settle marked needs-resolution holds every other topic), the replay,
 * regeneration and validation (`Invalid`), commit, push and pull request; the new entry records the commit pushed. With
 * no names, a checkout that is not a candidate (invalid, not present, unmanaged, read-only) is skipped, and one with no
 * usable `[contribute]` is refused only when it has edits.
 *
 * A `check` run takes no lock, settles nothing and reads the record without refreshing it or writing it: unresolved
 * markers refuse it, it holds a change behind an entry of the same topic, a marked entry or one sharing a path, and
 * reports any other as `Submitted` with `pr` none ("would submit").
 *
 * Fails only with `UnknownCheckoutError`, for a name the set does not declare, before anything runs.
 *
 * @public
 */
export const submitCheckouts = Effect.fn("Submit.submitCheckouts")(function* (set: BundleSet, options: SubmitOptions) {
	const declared = set.checkouts.map((entry) => entry.name);
	for (const name of options.names) {
		if (!declared.includes(name)) return yield* new UnknownCheckoutError({ name, declared });
	}
	const wanted = new Set(options.names);
	const named = options.names.length > 0;
	const selected = named ? set.checkouts.filter((entry) => wanted.has(entry.name)) : set.checkouts;

	const git = yield* Git;
	const path = yield* Path.Path;
	const record = yield* InFlightRecord;
	const access = yield* SubmitGitHub;
	const scope = yield* Effect.scope;
	// The consumer named in a knowledge commit's trailer: only one GitHub says is public, read once per run. A private
	// consumer's name must never land in another repository's history, so anything short of public names nobody.
	let consumer: Option.Option<string> | undefined;
	const consumerFor = (client: GitHubClient["Service"]) =>
		consumer !== undefined
			? Effect.succeed(consumer)
			: Option.match(set.repo, {
					onNone: () => Effect.succeed(false),
					onSome: (repo) => isPublicRepository(repo).pipe(Effect.provideService(GitHubClient, client)),
				}).pipe(
					Effect.map((open) => (open ? set.repo : Option.none<string>())),
					Effect.tap((named) => Effect.sync(() => (consumer = named))),
				);

	// One token and one client per run, asked for by the first checkout that needs them.
	const session = githubSession(options.token, access, scope);
	const tokenValue = session.tokenValue;

	/** The backups the settle steps' reports name, each in its outcome's `settled`. */
	const reported: Array<ReportedBackups> = [];

	const submitOne = (checkout: CheckoutEntry) =>
		Effect.gen(function* () {
			const name = checkout.name;
			const dir = checkout.real ?? checkout.path;
			const scrub = scrubber(dir, tokenValue);
			/** The checkout as a command prints it, relative to the project. */
			const shown = path.relative(set.projectRoot, checkout.path).split(path.sep).join("/") || ".";
			// What a replay that changes nothing reports as left in place: the collected not-carried paths.
			let notCarried: ReadonlyArray<string> = [];
			// What the settle step did, added to whatever outcome follows it.
			let settled: Option.Option<SubmitSettled> = Option.none();

			const program = Effect.gen(function* () {
				const decided = policyOf(checkout, set.config);
				let deferred: Option.Option<SubmitRefusal> = Option.none();
				if (Result.isFailure(decided)) {
					const refusal = decided.failure;
					if (!named && NOT_CANDIDATE.has(refusal.code)) return Option.none<SubmitOutcome>();
					if (named || NOT_CANDIDATE.has(refusal.code)) return yield* refused(name, refusal.code, refusal.message);
					deferred = Option.some(refusal);
				}

				const url = yield* checkoutOrigin(set, checkout, dir);

				const edits = yield* collectEdits(checkout, set);
				notCarried = edits.notCarried;
				const gitDir = yield* git.gitDir(dir).pipe(untrusted);
				const inflight = yield* record.read(gitDir);
				const { entries } = inflight;
				const sameTopicIn = (file: InFlightFile) =>
					file.entries.find((entry) => options.topic !== "" && entry.topic === options.topic);
				const sameTopic = sameTopicIn(inflight);
				/** {@link unrecordedIn} for this checkout; none when its followed branch is not known without the network. */
				const unrecordedFor = (file: InFlightFile) =>
					followedOffline(checkout, dir).pipe(
						untrusted,
						Effect.orElseSucceed(() => Option.none<string>()),
						Effect.flatMap(
							Option.match({
								onNone: () => Effect.succeed(Option.none<string>()),
								onSome: (followed) => unrecordedIn({ checkout, dir, followed, set }, file, shown, options.topic),
							}),
						),
					);
				// No edits to carry (read once, and again after a settle step moved the checkout): already open under this
				// topic, or nothing to submit.
				const nothingFor = (now: CheckoutEdits, file: InFlightFile) =>
					Effect.gen(function* () {
						const same = sameTopicIn(file);
						if (same === undefined) {
							return Option.some<SubmitOutcome>({
								_tag: "NothingToSubmit",
								checkout: name,
								notCarried: now.notCarried,
								alreadyOn: Option.none(),
							});
						}
						const drop = dropTopicOf(same);
						// A clean checkout may hold the resolution as a commit made by hand, which the user must not think is lost.
						const unrecorded = drop.dropTopic === undefined ? Option.none<string>() : yield* unrecordedFor(file);
						return Option.some<SubmitOutcome>({
							_tag: "AlreadyOpen",
							checkout: name,
							pr: prNumber(same),
							...drop,
							...Option.match(unrecorded, { onNone: () => ({}), onSome: (message) => ({ unrecorded: message }) }),
						});
					});
				// A stopped move may have taken every edit out of the checkout: then only the settle step can tell.
				if (edits.paths.length === 0 && inflight.carried === undefined) return yield* nothingFor(edits, inflight);
				if (Option.isSome(deferred)) return yield* refused(name, deferred.value.code, deferred.value.message);
				const policy = Result.getOrThrow(decided) as SubmitPolicy;
				if (!options.check && !isTopic(options.topic)) {
					return yield* refused(
						name,
						"invalid-topic",
						`the topic ${JSON.stringify(options.topic.slice(0, 80))} is not a kebab slug of at most 60 characters`,
					);
				}
				const signing = yield* resolveSigning(policy, dir).pipe(
					Effect.mapError(
						(refusal) => new SubmitRefusal({ checkout: name, code: refusal.code, message: refusal.message }),
					),
				);
				const approval = matchesNeedsApproval(edits.paths, policy.needsApproval);
				if (policy.flow === "push" && approval.length > 0) {
					return yield* refused(
						name,
						"needs-approval",
						`${approval.join(", ")} must wait for a human approval, which the push flow cannot give; submit them through a pull request`,
					);
				}

				const refuseUnresolved = (markers: {
					readonly unresolved: ReadonlyArray<ConflictedPath>;
					readonly linkedOut: ReadonlyArray<string>;
				}) => {
					const read = markers.unresolved.flatMap(({ path }) =>
						markers.linkedOut.includes(path) ? [] : [printable(path)],
					);
					const away = markers.linkedOut.map(printable);
					return refused(
						name,
						"unresolved-conflict",
						[
							...(read.length > 0
								? [
										// Only a count is known, so an example the resolution kept can be what is over it.
										`${read.join(", ")} ${read.length === 1 ? "holds" : "hold"} more conflict marker lines (starting <<<<<<< or >>>>>>>) than okfit counted as ${read.length === 1 ? "the" : "each"} file's own; resolve the conflict settle wrote there, or, if it is resolved and those lines are an example, reword the example, then submit again`,
									]
								: []),
							...(away.length > 0
								? [
										`${away.join(", ")} had conflict markers settle wrote and cannot be read, because a link in a directory above leads out of the checkout; put the directory back, resolve the conflict, then submit again`,
									]
								: []),
						].join("; "),
					);
				};

				if (options.check) {
					if (inflight.carried !== undefined) return yield* refused(name, "unsettled", stoppedMoveMessage(name));
					// An earlier update's checkout move is unfinished, or left a commit no entry names. A real submit first tries to
					// finish the move in its settle step and is refused when that fails; a check moves nothing, so it always is.
					const left = Option.getOrUndefined(yield* retiredLeft({ checkout, dir }, inflight));
					if (left !== undefined) {
						return yield* refused(
							name,
							"unsettled",
							left === REASONS.orphanCommit ? `${left}; ${ORPHAN_UNFETCHED}` : left,
						);
					}
					const markers = yield* recordedConflicts(dir, inflight);
					if (markers.unresolved.length > 0) return yield* refuseUnresolved(markers);
					const marked = entries.find((entry) => entry.state === "needs-resolution" && entry.topic !== options.topic);
					const hold = sameTopic ?? marked ?? entries.find((entry) => overlaps(edits.paths, entry));
					return Option.some<SubmitOutcome>(
						hold !== undefined
							? { _tag: "Held", checkout: name, behind: prNumber(hold), ...resolveTopicOf(hold, options.topic) }
							: {
									_tag: "Submitted",
									checkout: name,
									pr: Option.none(),
									pushed: "",
									waitingOnApproval: approval.length > 0,
									branch: "",
									paths: edits.paths,
									notCarried: edits.notCarried,
									checkoutMoved: false,
									keptBy: [],
									overwrittenGenerated: [],
								},
					);
				}

				// Everything from here on runs under the checkout's lock: a settle run (the monitor's, say) moving the checkout
				// or writing the record meanwhile would be measured against nothing.
				const locked = Effect.gen(function* () {
					const followed = yield* followedOf(checkout, dir, url);
					if (followed === "") {
						return yield* stop({
							_tag: "Failed",
							checkout: name,
							operation: "follow-state",
							message: "the remote names no default branch to follow",
						});
					}
					// Before any count of commits. When it fails, so does the fetch that every submit makes.
					yield* joinHistory(dir, url, followed).pipe(untrusted, Effect.ignore);
					yield* clearReplayLeftovers(dir, followed);
					const repo = githubRepoRef(checkout.repo);
					// Only a GitHub repository needs a token: its pull requests, and the live rules check.
					const resolvedToken = Option.isSome(repo) ? yield* session.token : Result.fail(undefined);
					if (policy.flow === "pull-request") {
						if (Option.isNone(repo)) {
							return yield* refused(
								name,
								"not-github",
								`${checkout.repo} is not on github.com, so no pull request can be opened; use flow = "push"`,
							);
						}
						if (Result.isFailure(resolvedToken)) {
							return yield* refused(name, "no-token", resolvedToken.failure?.message ?? "no GitHub token");
						}
					}
					const context = Result.isSuccess(resolvedToken)
						? Option.some(yield* session.services(resolvedToken.success))
						: Option.none<Context.Context<GitHubClient | PullRequest>>();
					if (Option.isSome(context)) {
						const rules = yield* readRules(checkout.repo, followed, { policy }).pipe(
							Effect.provideService(GitHubClient, Context.get(context.value, GitHubClient)),
						);
						if (rules._tag === "Checked" && rules.mismatches.length > 0) {
							return yield* refused(
								name,
								"rules-mismatch",
								rules.mismatches.map((mismatch) => mismatch.message).join("; "),
							);
						}
					}

					// The settle step: a pull request merged or closed since the last submit is landed or withdrawn first, a
					// conflict resolved into the checkout, a failed check marked. Only a pull-request checkout whose
					// record names something has anything to settle. It may move the checkout, so the edits are read again after it.
					let file = yield* record.read(gitDir);
					let current = edits;
					let reports: ReadonlyArray<SettleReport> = [];
					const inFlight = file.entries.length + file.retired.length + file.built.length > 0;
					if (policy.flow === "pull-request" && (inFlight || file.carried !== undefined)) {
						reports = yield* settleFirst(set, checkout, session);
						settled = settledBy(reports, file.conflicted);
						if (Option.isSome(settled)) reported.push({ gitDir, saved: settled.value.saved });
						file = yield* record.read(gitDir);
						if (file.carried !== undefined) return yield* refused(name, "unsettled", stoppedMoveMessage(name));
						current = yield* collectEdits(checkout, set);
						notCarried = current.notCarried;
						if (current.paths.length === 0) return yield* nothingFor(current, file);
					}
					// An earlier update's checkout move the settle step could not finish, or a commit only a drop takes out: nothing
					// goes out, for any topic.
					const left = Option.getOrUndefined(yield* retiredLeft({ checkout, dir }, file));
					if (left !== undefined) return yield* refused(name, "unsettled", left);

					// Conflict markers settle wrote refuse every topic until resolved; a resolved path leaves the list.
					const markers = yield* recordedConflicts(dir, file);
					if (markers.changed) {
						file = { ...file, conflicted: markers.unresolved };
						yield* record.write(gitDir, file);
					}
					if (markers.outside.length > 0) {
						settled = Option.some({
							...Option.getOrElse(settled, () => NOTHING_SETTLED),
							outside: markers.outside.map(printable),
						});
					}
					if (markers.unresolved.length > 0) return yield* refuseUnresolved(markers);

					const job: Publish = {
						checkout,
						dir,
						url,
						edits: current,
						set,
						bytes: yield* snapshotEdits(dir, current.paths),
						policy,
						signing,
						followed,
						topic: options.topic,
						title: options.title,
						body: options.body,
						consumer: Option.isSome(context)
							? yield* consumerFor(Context.get(context.value, GitHubClient))
							: Option.none<string>(),
					};

					if (policy.flow === "push") {
						const { pushed, moved, keptBy, overwrittenGenerated } = yield* publishPush(job);
						return Option.some<SubmitOutcome>({
							_tag: "Submitted",
							checkout: name,
							pr: Option.none(),
							pushed,
							waitingOnApproval: false,
							branch: followed,
							paths: current.paths,
							notCarried: current.notCarried,
							checkoutMoved: moved,
							keptBy,
							overwrittenGenerated,
						});
					}

					const services = Option.getOrThrow(context);
					const ref = Option.getOrThrow(repo);
					const withGitHub = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
						effect.pipe(Effect.provideService(PullRequest, Context.get(services, PullRequest)), Repo.provide(ref));

					// Only settle removes an entry: one still merged or closed after the settle step is one it could not move.
					const open = yield* withGitHub(refresh(file.entries));
					const stuck = open.filter(({ standing }) => standing === "merged" || standing === "closed");
					if (stuck.length > 0) return yield* refused(name, "unsettled", unsettledMessage(name, stuck, reports));
					const live = file.entries;

					const settleJob: SettleJob = {
						checkout,
						dir,
						gitDir,
						url,
						followed,
						base: "",
						set,
						policy,
						signing,
						consumer: job.consumer,
					};

					// The entry of this topic settle marked needs-resolution: its pull request is updated, never a second one opened.
					const marked = live.findIndex((entry) => entry.state === "needs-resolution" && entry.topic === options.topic);
					if (marked >= 0) {
						// First, since they may be the change itself: a clean checkout gets the same answer (`nothingFor`).
						const strays = yield* unrecordedIn(settleJob, file, shown, options.topic);
						if (Option.isSome(strays)) return yield* refused(name, "checkout-moved", strays.value);
						const onLocal = yield* localState(settleJob, live, shown, file.retired);
						if (Option.isSome(onLocal.refusal)) return yield* refused(name, "checkout-moved", onLocal.refusal.value);
						return Option.some(
							yield* withGitHub(
								updateMarked({
									job: settleJob,
									file,
									index: marked,
									edits: current,
									title: options.title,
									confirmRemoved: options.confirmRemoved === true,
									shown,
									scrub,
								}),
							),
						);
					}

					const hold = holdFor(open, current.paths, options.topic);
					if (Option.isSome(hold)) {
						return Option.some<SubmitOutcome>({
							_tag: "Held",
							checkout: name,
							behind: prNumber(hold.value),
							...resolveTopicOf(hold.value, options.topic),
						});
					}

					const onLocal = yield* localState(settleJob, live, shown, file.retired, recordedCommits(file));
					if (Option.isSome(onLocal.refusal)) return yield* refused(name, "checkout-moved", onLocal.refusal.value);
					const published = yield* withGitHub(publishPullRequest(job, onLocal.on));
					// Recorded before the checkout moves, so a move or a later write that fails never leaves an open PR unrecorded.
					const entry: InFlightEntry = {
						topic: options.topic,
						branch: published.branch,
						pr: Option.some(published.pullRequest.number),
						localCommit: "",
						paths: current.paths,
						submittedAt: DateTime.formatIso(yield* DateTime.now),
						// What the remote branch holds: the lease every later rewrite of it is measured against.
						pushedCommit: Option.some(published.pushed),
						state: "open",
						reason: Option.none(),
						conflictPaths: [],
						repairs: 0,
						requeues: 0,
						rejections: 0,
						attemptedCommit: Option.none(),
					};
					yield* record.write(gitDir, { ...file, entries: [...live, entry] });
					const { moved, keptBy, overwrittenGenerated } = yield* moveCheckout(job, published.branch, published.local);
					if (Option.isSome(moved)) {
						yield* record.write(gitDir, { ...file, entries: [...live, { ...entry, localCommit: moved.value }] });
					}
					return Option.some<SubmitOutcome>({
						_tag: "Submitted",
						checkout: name,
						pr: Option.some({ number: published.pullRequest.number, url: published.pullRequest.url }),
						pushed: published.pushed,
						waitingOnApproval: published.waitingOnApproval,
						branch: published.branch,
						paths: current.paths,
						notCarried: current.notCarried,
						checkoutMoved: Option.isSome(moved),
						keptBy,
						overwrittenGenerated,
					});
				});

				return yield* withCheckoutLock(gitDir, locked).pipe(
					Effect.catchTag("CheckoutBusy", () => refused(name, "busy", BUSY_MESSAGE)),
				);
			});

			return yield* program.pipe(
				Effect.catch((error) => Effect.succeed(Option.some(outcomeOf(name, scrub, error, notCarried)))),
				Effect.map((found: Option.Option<SubmitOutcome>) =>
					Option.map(
						found,
						(outcome): SubmitOutcome =>
							Option.match(settled, { onNone: () => outcome, onSome: (step) => ({ ...outcome, settled: step }) }),
					),
				),
			);
		});

	const outcomes = yield* Effect.forEach(selected, submitOne);
	// Not before: a submit killed after its settle step reports nothing, and the next settle then names the step's backup.
	yield* finishReported(reported);
	return outcomes.flatMap((outcome) => Option.toArray(outcome));
}, Effect.scoped);
