import type { Option, Redacted } from "effect";
import { Schema } from "effect";
import type { SubmitRefusal } from "../submit/policy.js";
import { isTopic } from "../submit/policy.js";

/**
 * How far a settle run may go. `foreground` does everything; `remote-only` (what the monitor runs) never changes the
 * checkout's files, index, `HEAD` or branches, but for the `okfit-submit/<topic>` branch and temporary worktree a killed
 * run left, which it removes; it may fetch, push under the lease, request auto-merge and write the in-flight record; `check` only reads: no push, no auto-merge request, no record write and no checkout change.
 *
 * @public
 */
export type SettleMode = "foreground" | "remote-only" | "check";

/**
 * What `settleCheckouts` asks for.
 *
 * @public
 */
export interface SettleOptions {
	/** The checkouts to settle; empty means every managed, writable, present one with something in flight. */
	readonly names: ReadonlyArray<string>;
	readonly mode: SettleMode;
	/** Whether a `remote-only` run may make a signed repair commit (`[settle] sign_in_background`, see `signInBackground`). */
	readonly signInBackground: boolean;
	/** How long the signing program may take for one repair commit. Default 30 000. */
	readonly signTimeoutMillis?: number;
	/** The caller (submit) already holds the checkout's lock: settle does not take it again. */
	readonly lockHeld?: boolean;
	/** A token to use before `GH_TOKEN`, `GITHUB_TOKEN` and `gh auth token`, as submit takes one. */
	readonly token?: Option.Option<Redacted.Redacted<string>>;
	/**
	 * In-flight entries to forget, foreground only (any other mode is `Refused` `drop-needs-foreground`): a topic,
	 * matched exactly, or `#<n>` (the entry's position in the record, from 1, as a report names an entry whose topic is
	 * not a topic). Their pull requests and the remote are never touched. The name of a `REASONS.orphanCommit` row takes
	 * that commit out of the checkout, its change saved; every such commit must be named in one run.
	 */
	readonly drop?: ReadonlyArray<string>;
	/**
	 * The topic of a marked entry whose lost edits to put back, foreground only and with exactly one named checkout (else
	 * `Refused` `restore-needs-foreground` or `restore-needs-one-checkout`): what the pull request changes and the working
	 * files lack is merged into them, and nothing of what they hold is overwritten. The other entries are settled as
	 * always; this one's pull request is not touched.
	 */
	readonly restore?: string;
}

/**
 * What settle did, or found, for one in-flight entry. `topic` is the entry's topic when it is one, else `#<n>`, its
 * position in the record from 1 (what `drop` takes); `pr` is its pull request number, `0` when the record holds none.
 * `Failed` with an empty `topic` is a failure of the whole checkout after its preflight (the fetch of the followed
 * branch, say). `Withdrawn.patch` and `Dropped.patch` are relative to the checkout's git directory.
 *
 * @remarks
 * What is safe to print where a model reads it: `_tag`, `topic`, `pr`, `on`, `action`, `unsaved`, `from` (always an
 * object id), `operation`, `reason` (always
 * one of okfit's own fixed phrases, never text from the record or GitHub), `check` (a required check's name through
 * `checkName`: one line, at most 80 characters, control and format characters replaced), and the path lists, each
 * path printable. `Failed.message` is not: it is diagnostic text for a person, and for a git failure it is the kit's
 * command error text (the redacted command and the line of stderr git, ssh or the remote server wrote), so it may hold
 * text the remote controls. Never put it on a line delivered to a model.
 *
 * @public
 */
export type SettleOutcome =
	| { readonly _tag: "Landed"; readonly topic: string; readonly pr: number }
	| { readonly _tag: "Repaired"; readonly topic: string; readonly pr: number }
	| { readonly _tag: "Requeued"; readonly topic: string; readonly pr: number }
	| {
			readonly _tag: "Waiting";
			readonly topic: string;
			readonly pr: number;
			readonly on: "queue" | "checks" | "approval";
	  }
	| {
			readonly _tag: "NeedsResolution";
			readonly topic: string;
			readonly pr: number;
			readonly reason: string;
			readonly paths: ReadonlyArray<string>;
			readonly check: Option.Option<string>;
	  }
	| { readonly _tag: "Withdrawn"; readonly topic: string; readonly pr: number; readonly patch: string }
	| {
			readonly _tag: "NeedsForeground";
			readonly topic: string;
			readonly pr: number;
			/** `finish`: an earlier update's checkout move did not finish; only a foreground run finishes it. */
			readonly action: "land" | "resolve" | "withdraw" | "sign" | "finish";
	  }
	| { readonly _tag: "Failed"; readonly topic: string; readonly operation: string; readonly message: string }
	| {
			readonly _tag: "Dropped";
			readonly topic: string;
			readonly patch: Option.Option<string>;
			/** Present only when the entry had a commit and nothing of it could be saved: none of its commits can be read. */
			readonly unsaved?: true;
			/** Present only when the patch was read from a commit nothing shows okfit made: that commit's object id. */
			readonly from?: string;
	  }
	| {
			/** What `restore` put back. */
			readonly _tag: "Restored";
			readonly topic: string;
			readonly pr: number;
			/** The files written; empty when the working files held the pull request's whole change. */
			readonly paths: ReadonlyArray<string>;
			/** The ones of them that now hold conflict markers to resolve. */
			readonly conflicted: ReadonlyArray<string>;
	  };

/**
 * Why settle refused a `drop` or a `restore`: `drop-needs-foreground` and `restore-needs-foreground` (outside a
 * foreground run), `drop-needs-one-checkout` and `restore-needs-one-checkout` (without exactly one named checkout).
 *
 * @public
 */
export const SettleDropRefusalCode = Schema.Literals([
	"drop-needs-foreground",
	"drop-needs-one-checkout",
	"restore-needs-foreground",
	"restore-needs-one-checkout",
]);
/** @public */
export type SettleDropRefusalCode = typeof SettleDropRefusalCode.Type;

/**
 * Why settle refused a checkout: submit's preflight codes and the ones for a `drop` or a `restore`
 * ({@link SettleDropRefusalCode}).
 *
 * @public
 */
export type SettleRefusalCode = SubmitRefusal["code"] | SettleDropRefusalCode;

/**
 * What settle came to for one checkout.
 *
 * @remarks
 * `Settled` holds one outcome per in-flight entry, in record order, then one (`pr` `0`) per commit the checkout holds
 * and the record names whose entry is gone, and per checkout: `behind`, the commits the
 * fetched followed branch has beyond the checkout's `HEAD`; `pinDrift`, whether the checkout's `HEAD` differs from the
 * gitlink the consumer's index records (false when it records none); `onFollowed`, whether the checkout is on its
 * followed branch; `conflicted`, the paths the record lists as holding conflict markers settle wrote; and, from the
 * checkout moves, `saved` (patch files this run kept under the git directory, relative to it), `unapplied` (paths
 * whose edit okfit could not confirm is fully in the working tree: saved, check it), `leftover` (backups that may hold
 * edits the working tree does not have: every one an earlier run left when this run moved the checkout, and in a
 * foreground run each one whose edits the working tree does not show and whose move stopped before a report named it,
 * or was an update's, which names none; never removed) and
 * `overwrittenGenerated` (generated files whose working edits the move replaced). `Busy`: another run holds the
 * checkout's lock, nothing changed. `Refused`: the checkout was refused, with submit's preflight code,
 * or the one for a `drop` or a `restore` ({@link SettleDropRefusalCode}).
 *
 * Safe to print where a model reads it: every field but `Refused.message` and each outcome's `Failed.message` (see
 * {@link SettleOutcome}): `checkout` (the consumer's own name for it), `behind`, `pinDrift`, `onFollowed`, `code` and
 * the path lists. `Refused.message` is diagnostic text for a person, like `Failed.message`.
 *
 * @public
 */
export type SettleReport =
	| {
			readonly _tag: "Settled";
			readonly checkout: string;
			readonly outcomes: ReadonlyArray<SettleOutcome>;
			readonly behind: number;
			readonly pinDrift: boolean;
			readonly onFollowed: boolean;
			readonly conflicted: ReadonlyArray<string>;
			readonly saved: ReadonlyArray<string>;
			readonly unapplied: ReadonlyArray<string>;
			readonly leftover: ReadonlyArray<string>;
			readonly overwrittenGenerated: ReadonlyArray<string>;
			/**
			 * Present when an earlier run stopped after it took working edits out of the checkout and this one put them back:
			 * the files written.
			 */
			readonly putBack?: ReadonlyArray<string>;
	  }
	| { readonly _tag: "Busy"; readonly checkout: string }
	| {
			readonly _tag: "Refused";
			readonly checkout: string;
			readonly code: SettleRefusalCode;
			readonly message: string;
	  };

/**
 * The fixed reasons settle records and reports: okfit's own text, one per cause. A front end prints a reason only when
 * it equals one of these values, since the record a reason is read from is not trusted.
 *
 * @public
 */
export const REASONS = {
	conflict: "the change conflicts with the followed branch; the clashing files hold conflict markers",
	notCarried: "the change no longer applies on the followed branch; the clashing files hold conflict markers",
	repairCap: "the pull request was repaired 3 times, okfit's limit, so okfit leaves it for a person",
	requeueCap: "okfit asked GitHub to merge this pull request again 3 times, its limit, so okfit leaves it for a person",
	rejectionCap:
		"okfit's repair of this pull request ended 10 times in a row without a push; fix the pull request by hand, or drop the entry with okfit bundles settle <checkout> --drop <topic>",
	alreadyOnBase:
		"the followed branch already holds this change but the pull request is still open; close the pull request, or drop the entry with okfit bundles settle <checkout> --drop <topic or '#n'>",
	unfinished:
		"okfit could not finish moving this checkout after an earlier update, so nothing else was done; run okfit bundles settle <checkout> to see the failing step, or drop the entry with okfit bundles settle <checkout> --drop <topic>, naming in the same run every invalid or untrusted entry and every commit left behind (repeat --drop)",
	dropMiss: "a --drop name matched no in-flight entry in this checkout; nothing was dropped for it",
	dropNeedsOne: "--drop forgets entries of one checkout: name exactly one checkout with it",
	restoreMiss: "the --restore topic matched no in-flight entry in this checkout; nothing was restored",
	restoreNothing:
		"--restore puts back edits only for a pull request okfit marked needs-resolution whose change is working edits here; this one is not, so nothing was restored",
	restoreNeedsOne: "--restore puts back the edits of one checkout: name exactly one checkout with it",
	blocked:
		"another in-flight entry in this checkout is invalid, so settle will not move the checkout; drop every invalid entry in one run with okfit bundles settle <checkout> --drop <topic or '#n'> (repeat --drop for each), then run settle again",
	foreign: "the branch holds a commit okfit did not push",
	noCommit: "the in-flight entry has no recorded commit okfit pushed, so okfit never rewrites its branch",
	invalid: "the change does not validate on the new base",
	checkFailed: "a required check failed",
	notOurs: "the pull request is not the one okfit opened for the entry's branch into the followed branch",
	noPullRequest: "the in-flight entry records no pull request and none is open from its branch",
	outsideRoots: "the rebuilt change reaches outside the bundles okfit may write",
	noNamespace:
		"the knowledge repository's [contribute] branch pattern needs a prefix ending in `/` before {topic} (such as okf/{topic}) before okfit rewrites a branch; or drop the entry with okfit bundles settle <checkout> --drop <topic or '#n'>, naming every invalid entry of the checkout in the same run (repeat --drop)",
	badEntry:
		"the in-flight entry does not name okfit's own branch for its topic, so okfit will not act on it; drop it with okfit bundles settle <checkout> --drop <topic or '#n'>, naming every invalid entry of the checkout in the same run (repeat --drop)",
	untrustedCommit:
		"the in-flight entry names a local commit that is neither in this checkout nor one okfit made for it, so okfit will not push or rebuild it; dropping the entry is the user's call: okfit bundles settle <checkout> --drop <topic or '#n'>",
	orphanCommit:
		"this checkout holds a commit of an earlier update whose in-flight entry is gone, so okfit will not move the checkout; dropping it is the user's call: okfit bundles settle <checkout> --drop <topic or '#n'> saves its change as a patch and takes it out of the checkout (repeat --drop to name every such commit in one run)",
} as const;

/**
 * What an outcome asks of the agent next, one fixed word: `submit` (fix the files and submit the same topic, which
 * updates the pull request: only for an entry settle marked `needs-resolution`, under a topic that is a topic),
 * `drop` (no submit can fix it: forget the entry with `okfit bundles settle <checkout> --drop <topic>`), `settle` (run
 * a foreground `okfit bundles settle <checkout>`, which acts or shows why it cannot) or `none`.
 *
 * @public
 */
export type SettleNext = "submit" | "drop" | "settle" | "none";

/**
 * The next word of each reason in {@link REASONS}. `submit` only for the causes settle writes as a mark, the ones a
 * submit of the same topic answers by updating the pull request (the update route): a conflict Resolve carried back,
 * a failed required check and a rebuild that does not validate. `blocked` is `settle`: the remedy is the drop of
 * another entry, which that entry's own row names.
 *
 * @public
 */
export const REASON_NEXT: { readonly [K in keyof typeof REASONS]: SettleNext } = {
	conflict: "submit",
	notCarried: "submit",
	checkFailed: "submit",
	invalid: "submit",
	repairCap: "drop",
	requeueCap: "drop",
	rejectionCap: "drop",
	alreadyOnBase: "drop",
	unfinished: "drop",
	foreign: "drop",
	noCommit: "drop",
	notOurs: "drop",
	noPullRequest: "drop",
	outsideRoots: "drop",
	noNamespace: "drop",
	badEntry: "drop",
	blocked: "settle",
	dropMiss: "none",
	dropNeedsOne: "none",
	restoreMiss: "none",
	restoreNothing: "none",
	restoreNeedsOne: "none",
	untrustedCommit: "drop",
	orphanCommit: "drop",
};

const NEXT_BY_REASON: ReadonlyMap<string, SettleNext> = new Map(
	(Object.keys(REASONS) as Array<keyof typeof REASONS>).map((key) => [REASONS[key], REASON_NEXT[key]]),
);

/**
 * The {@link SettleNext} word for an outcome, decided here so every front end picks its line by it. A
 * `NeedsResolution` takes its reason's word ({@link REASON_NEXT}; a reason okfit does not know is `settle`), and a
 * `submit` under a topic that is not a topic (an `#<n>` entry) is `drop`; `NeedsForeground` is `settle`; a `Failed`
 * is `settle`, but `none` for a `--drop` or `--restore` name there was nothing to do for; `Restored` is `submit`; every
 * other outcome is `none`.
 *
 * @public
 */
export const settleNext = (outcome: SettleOutcome): SettleNext => {
	switch (outcome._tag) {
		case "NeedsResolution": {
			const next = NEXT_BY_REASON.get(outcome.reason) ?? "settle";
			return next === "submit" && !isTopic(outcome.topic) ? "drop" : next;
		}
		case "NeedsForeground":
			return "settle";
		case "Failed":
			return NEXT_BY_REASON.get(outcome.message) === "none" ? "none" : "settle";
		case "Restored":
			return "submit";
		default:
			return "none";
	}
};
