import { Git } from "@effected/git";
import { PullRequest } from "@effected/github";
import { Effect, Option, Result } from "effect";
import type { SettleJob } from "../settle/change.js";
import { refusal, validateEntry } from "../settle/change.js";
import { readStateIn, stoppedBackups } from "../settle/checkout.js";
import type { SettleRun } from "../settle/entry.js";
import { invalidIndexes, recordedCommits, shownPr } from "../settle/entry.js";
import { makeLedger } from "../settle/ledger.js";
import { checkoutMoves } from "../settle/moves.js";
import { rebuildEntry } from "../settle/rebuild.js";
import type { Adoption } from "../settle/trust.js";
import { cleanTip, madeEarlier, readAdoption, shownCommits } from "../settle/trust.js";
import type { CheckoutEdits } from "./edits.js";
import { OBJECT_ID, editsPatch, failWith, inCheckout, printable, shellWord } from "./edits.js";
import type { InFlightEntry, InFlightFile } from "./inflight.js";
import { InFlightRecord } from "./inflight.js";
import { LOCAL_BRANCH } from "./publish.js";
import type { SubmitOutcome } from "./run.js";

/** The fixed messages of the update route's refusals: okfit's own text, from the vetted checkout name and topic. */
const foreignMessage = (checkout: string, topic: string): string =>
	`the pull request's branch holds a commit okfit did not push, so okfit will not update it; fix the pull request by hand, or drop the entry with okfit bundles settle ${printable(checkout)} --drop ${topic}`;
const IN_QUEUE =
	"the pull request is in the merge queue, so okfit will not push to it; nothing was pushed, so submit again once it leaves the queue";
const NOT_OPEN =
	"the pull request was merged or closed, or its branch deleted, since settle read it; nothing was pushed, so submit again for settle to land or withdraw it";
const SIGNING = "the commit could not be signed; nothing was pushed";

const NO_BASE =
	"okfit could not read the followed branch's commit in the checkout, so it cannot tell what the checkout holds; nothing was pushed; submit again";
/** How many commits an entry keeps in `replaced`. */
const REPLACED_MAX = 20;
/**
 * The recorded local commit is not beyond the followed branch. Submit's own check of the checkout runs just before and
 * has refused one `HEAD` lacks, so the only case left is that the followed branch already holds it.
 */
const alreadyFollowed = (checkout: string, topic: string): string =>
	`the followed branch already holds the local commit okfit recorded for this change, so okfit has nothing to update the pull request with; dropping the entry is the user's call: okfit bundles settle ${printable(checkout)} --drop ${topic}, then submit your edits under a new topic`;
/** A Resolve that left the checkout as it was: `reason` is the move's own, `back` a command that leads out, if one does. */
const notMoved = (reason: string, back: string | undefined): string =>
	`the change still conflicts with the followed branch, and okfit could not move the checkout onto it to show where: ${reason}. Nothing was pushed and the checkout was left as it is; ${back === undefined ? "put that right" : `run ${back}`}, then submit again`;
/** A Resolve that failed once it may have changed the checkout: the next settle, a submit's own too, puts the edits back. */
const stoppedMessage = (checkout: string): string =>
	`the change still conflicts with the followed branch, and okfit stopped while it moved the checkout onto it, so the files there may have changed; nothing was pushed; run okfit bundles settle ${printable(checkout)}, which puts back the edits the files lack and names a backup of any it cannot, then submit again`;

/**
 * The files whose pushed change the working edits lack. Each reading has its own command, and the second one is the
 * user's to choose: an agent cannot know whether an edit was lost or taken out.
 */
const incompleteMessage = (checkout: string, topic: string, title: string, paths: ReadonlyArray<string>): string => {
	const [name, one] = [shellWord(printable(checkout)), paths.length === 1];
	const subject = title.trim() === "" ? "" : ` --title ${shellWord(printable(title))}`;
	return `the pull request's change to ${paths.map(printable).join(", ")} is not in the checkout, so an update would take it out of the pull request; nothing was pushed. Either the edits were lost, or the followed branch's version, or an earlier one of this change, was kept on purpose: check the list with the user first. If they were lost, run okfit bundles settle ${name} --restore ${topic}, which puts back only ${one ? "that change" : "those changes"} and saves what the ${one ? "file holds" : "files hold"} first, then submit again. If the user says ${one ? "it is" : "all of them are"} meant to leave the pull request, run okfit bundles submit ${name} --topic ${topic}${subject} --confirm-removed`;
};

/** What an update needs beyond the settle job: the record as read under the lock, the entry's index, the edits. */
export interface UpdateInput {
	readonly job: SettleJob;
	readonly file: InFlightFile;
	readonly index: number;
	readonly edits: CheckoutEdits;
	/** The new commit's subject and the pull request's new title; blank keeps both. */
	readonly title: string;
	/** The user said the files a refusal named may leave the pull request. */
	readonly confirmRemoved: boolean;
	/** The checkout's directory as a command prints it, relative to the project. */
	readonly shown: string;
	/** Removes the checkout's paths, the token and credentials from a message. */
	readonly scrub: (text: string) => string;
}

/** The part of a settle job that reading what `HEAD` holds needs. */
type ReadJob = Pick<SettleJob, "checkout" | "dir" | "followed" | "set">;

/** The followed branch's commit as the last fetch left it: the base the checkout is measured and rebuilt on. */
const fetchedBase = (job: ReadJob) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const base = yield* git
			.revParse(job.dir, `refs/remotes/origin/${job.followed}^{commit}`)
			.pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "base")));
		return OBJECT_ID.test(base) ? Option.some(base) : Option.none<string>();
	});

/** Every commit `HEAD` holds beyond `base`, by object id, and `HEAD` itself. */
const beyondBase = (job: ReadJob, base: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const head = yield* git
			.revParse(job.dir, "HEAD")
			.pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "local-commits")));
		if (!OBJECT_ID.test(head)) return yield* refusal(job, "local-commits", "the checkout's HEAD is not a commit");
		const beyond = yield* git
			.revList(job.dir, `${base}..${head}`)
			.pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "local-commits")));
		return { head, beyond };
	});

/**
 * The recorded commits of the entries that `HEAD` lost: not among the commits `beyond` the base it holds, nor held by
 * the followed branch, which needs no putting back. One that cannot be read counts as lost.
 */
const lostCommits = (job: ReadJob, file: InFlightFile, base: string, beyond: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const lost: Array<string> = [];
		for (const { localCommit: commit } of file.entries) {
			if (commit === "" || beyond.includes(commit)) continue;
			const followed =
				OBJECT_ID.test(commit) &&
				(yield* git.mergeBaseOption(job.dir, commit, base).pipe(
					inCheckout,
					Effect.map(Option.contains(commit)),
					Effect.orElseSucceed(() => false),
				));
			if (!followed) lost.push(commit);
		}
		return lost;
	});

/**
 * The commit `HEAD` can be put back to with a mixed reset so that what the user committed is working edits again: it
 * holds every recorded commit of a change in flight and none okfit did not record. None when there is no such commit,
 * or when that cannot be read.
 *
 * @remarks
 * None too when `HEAD` lost the recorded commit of any entry ({@link lostCommits}). The files may then lack its change,
 * so a reset to it would make the undoing of that change a working edit, which an update pushes. No commit of the
 * user's is taken as proof that they hold it: an amend carries okfit's trailers, but so does an older commit okfit made
 * for the same entry. The commit gone back to must also leave the followed branch where `HEAD` does; from an older one,
 * that branch's newer changes would read as the user's edits.
 */
const resetTip = (
	job: ReadJob,
	file: InFlightFile,
	base: string,
	{ head, beyond }: { readonly head: string; readonly beyond: ReadonlyArray<string> },
	lost: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		if (lost.length > 0) return Option.none<string>();
		const git = yield* Git;
		const known = recordedCommits(file);
		const fork = yield* git.mergeBaseOption(job.dir, base, head);
		if (Option.isNone(fork)) return Option.none<string>();
		const must = beyond.filter((commit) => known.has(commit));
		const tip = yield* cleanTip(job.dir, base, [...must, fork.value], known, must);
		if (Option.isNone(tip)) return tip;
		const leaves = yield* git.mergeBaseOption(job.dir, base, tip.value);
		return Option.contains(leaves, fork.value) ? tip : Option.none<string>();
	}).pipe(
		inCheckout,
		Effect.orElseSucceed(() => Option.none<string>()),
	);

/** Commits a way out has the user act on one by one: every one of them, where {@link shownCommits} stops at five. */
const listed = (commits: ReadonlyArray<string>): string => commits.map((commit) => commit.slice(0, 12)).join(", ");

/**
 * How the longer way out has the change of `strays` brought back, once they are saved on a branch and the checkout holds
 * the recorded commits again.
 *
 * @remarks
 * A cherry-pick, not a copy of the files: it brings only what a commit changed and shows two changes to the same lines
 * as a conflict, where whole files from an older commit would undo what a later update pushed without a word. It does
 * not take out what the user removed from a recorded commit, and shows no conflict there: {@link takenOut}. A commit
 * okfit made before for an entry in flight ({@link madeEarlier}) is named apart, to be left out: its change is in the
 * recorded commit already. That it was not amended is a guess, so the text says so. A merge has no change of its own to
 * pick. One that cannot be read is taken as the user's.
 */
const bringBack = (job: ReadJob, file: InFlightFile, shown: string, strays: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const mine: Array<string> = [];
		const merges: Array<string> = [];
		const earlier: Array<string> = [];
		// `rev-list` gives the newest first, and changes are brought back in the order they were made.
		for (const commit of strays.toReversed()) {
			const text = yield* git.readObject(job.dir, commit).pipe(
				inCheckout,
				Effect.map(Option.match({ onNone: () => "", onSome: (object) => object.text })),
				Effect.orElseSucceed(() => ""),
			);
			const [header = ""] = text.split("\n\n", 1);
			if (madeEarlier(text, file.entries)) earlier.push(commit);
			else if ((header.match(/^parent /gm) ?? []).length > 1) merges.push(commit);
			else mine.push(commit);
		}
		return [
			mine.length === 0
				? ""
				: ` bring back what your commits change (${listed(mine)}), one at a time and the oldest first, with git -C ${shown} cherry-pick -n <commit>, and where it reports a conflict keep both changes in the file and git -C ${shown} add it (do not copy whole files from your branch: those here may hold later fixes),`,
			merges.length === 0 ? "" : ` bring back by hand what you changed in a merge itself (${listed(merges)}),`,
			earlier.length === 0
				? ""
				: ` leave out what is an earlier version okfit made of a change in flight (${listed(earlier)}), unless you amended it,`,
		].join("");
	});

/**
 * How the longer way out has the user take out again what they removed from a recorded commit `HEAD` lost: the checkout
 * holds that commit again, and bringing back an amended one, or one made after a soft reset, brings what it changes
 * against its parent, where the removed part is not to be seen. Empty when none is lost.
 *
 * @remarks
 * Said whenever one is lost, since a commit does not show whether it replaces a recorded one: after a soft reset it has
 * no trailers. The diff therefore may show more than the user removed, a later fix their branch never had for one, and
 * the text says to keep that. One commit that holds all the lost ones is compared when there is one.
 */
const takenOut = (
	job: ReadJob,
	file: InFlightFile,
	base: string,
	shown: string,
	head: string,
	lost: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const ids = lost.filter((commit) => OBJECT_ID.test(commit));
		if (ids.length === 0) return "";
		const top = yield* cleanTip(job.dir, base, ids, recordedCommits(file), ids).pipe(inCheckout);
		const diffs = Option.match(top, { onNone: () => ids, onSome: (commit) => [commit] }).map(
			(commit) => `git -C ${shown} diff ${commit.slice(0, 12)} ${head.slice(0, 12)}`,
		);
		return ` if you took something out of okfit's own commit of a change in flight, as an amend can, take that out again by hand, since bringing your commits back does not (${diffs.join(" and ")} shows it; what your commits never had, such as a later fix, shows there as taken out too and must stay),`;
	});

/**
 * What a way out adds when okfit has no local commit of the entry `topic` that the update is for: the push is then the
 * working edits alone, so its change must be in the files, and a stash or another branch may hold it instead. Empty
 * otherwise. The pushed commit is named as the place it can be had from, when the checkout has it.
 */
const wholeChange = (job: ReadJob, file: InFlightFile, shown: string, topic: string) =>
	Effect.gen(function* () {
		const entry = file.entries.find((each) => each.topic === topic);
		if (entry === undefined || entry.localCommit !== "") return "";
		const git = yield* Git;
		const pushed = Option.getOrElse(entry.pushedCommit, () => "");
		const info = OBJECT_ID.test(pushed)
			? yield* git.objectInfo(job.dir, pushed).pipe(
					inCheckout,
					Effect.orElseSucceed(() => Option.none()),
				)
			: Option.none();
		const id = pushed.slice(0, 12);
		const from = Option.isSome(info)
			? ` (git -C ${shown} show ${id} prints it, git -C ${shown} cherry-pick -n ${id} brings back what they lack)`
			: "";
		return ` make sure the files then hold the pull request's whole change: okfit has no local commit of it, so an update replaces it with what they hold${from},`;
	});

/**
 * What a refusal says instead of a way back while the checkout has uncommitted changes: commit them with `git add`
 * `add` first. None when it has none; when that cannot be read, it may have some. Submodules' own changes are left out,
 * since these commands would not commit them.
 *
 * @remarks
 * `git switch` takes a deletion, or a staged revert, of what a recorded commit holds as already done, and the settle or
 * a cherry-pick then writes the file again without a word. Committed, it is among what is brought back
 * ({@link bringBack}) and in the diff of {@link takenOut}.
 */
const commitFirst = (job: ReadJob, shown: string, add: "-u" | "-A", branchOff = "") =>
	Effect.gen(function* () {
		const git = yield* Git;
		const uncommitted = yield* git.status(job.dir, { untrackedFiles: add === "-u" ? "no" : "all" }).pipe(
			inCheckout,
			Effect.map((changes) => changes.length > 0),
			Effect.orElseSucceed(() => undefined),
		);
		if (uncommitted === false) return Option.none<string>();
		const has = uncommitted
			? "also has changes that are not committed"
			: "may also have changes that are not committed (git status could not be read there)";
		return Option.some(
			`the checkout ${has}, and the way back can undo some of them without a word, such as a file you deleted; commit them in a commit of their own first (${branchOff}git -C ${shown} add ${add}, then git -C ${shown} commit), then submit again, which says how to keep your commits`,
		);
	});

/**
 * Why an update is refused while `HEAD` or `okf/local` holds commits the record does not name, and a way out that loses
 * none of them: they may be the resolution itself, committed by hand. None when both hold only recorded ones, unless
 * `HEAD` lost the recorded commit of `topic` and the checkout has uncommitted changes.
 *
 * @remarks
 * Saved on a branch first: a reset moves the branch `HEAD` is on. Then the mixed reset to {@link resetTip}, which keeps
 * every file as it is and makes their change working edits, which is what an update pushes. On another branch than
 * `okf/local` that reset is offered only when the update can go on from there: `okf/local` holds nothing, or stands on
 * that same commit, so that returning to it changes no file. Otherwise the user returns to `okf/local`, or, without one
 * to return to, a settle puts the recorded commits back; what theirs change is then brought back ({@link bringBack}),
 * and what they took out of a recorded commit taken out again ({@link takenOut}). An amended recorded commit gets that
 * longer way too. That way starts from committed changes only: over uncommitted ones to tracked files the user is first
 * told to commit them ({@link commitFirst}), and the next submit gives the rest. An untracked file asks for no commit
 * there: git refuses to write over one. When `HEAD` lost the recorded commit of `topic` and holds none of the user's, a
 * reset may have made its change working edits, new files untracked, so every change asks for the commit, on a new
 * branch when the checkout is on the followed one. Either way out also says what an update of an entry with no local
 * commit replaces ({@link wholeChange}): a reset leaves the files as they are, and they may never have held its change.
 * When only `okf/local` holds such commits, and `HEAD` did not lose the recorded commit of `topic`, the user is sent back
 * to it alone, where the next submit gives the rest.
 */
const straysIn = (
	job: ReadJob,
	file: InFlightFile,
	base: string,
	shown: string,
	topic: string,
	held: { readonly head: string; readonly beyond: ReadonlyArray<string> },
) =>
	Effect.gen(function* () {
		const known = recordedCommits(file);
		const strays = held.beyond.filter((commit) => !known.has(commit));
		const git = yield* Git;
		const { branch, local, localBeyond } = yield* Effect.gen(function* () {
			const branch = Option.getOrUndefined(yield* git.currentBranch(job.dir));
			const ref = `refs/heads/${LOCAL_BRANCH}`;
			if (branch === LOCAL_BRANCH || !(yield* git.refExists(job.dir, ref))) {
				return { branch, local: undefined, localBeyond: [] };
			}
			const localBeyond = yield* git.revList(job.dir, `${base}..${ref}`);
			return { branch, local: yield* git.revParse(job.dir, ref), localBeyond };
		}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "local-commits")));
		const goBack = `return to ${LOCAL_BRANCH} with git -C ${shown} switch ${LOCAL_BRANCH}`;
		const lost = yield* lostCommits(job, file, base, held.beyond);
		if (strays.length === 0) {
			const branchOff = branch === job.followed ? `git -C ${shown} switch -c <name>, then ` : "";
			// Another entry's lost commit is left to the settle: okfit itself loses one when a move stops halfway.
			const mayUndo = file.entries.some((entry) => entry.topic === topic && lost.includes(entry.localCommit));
			const first = mayUndo ? yield* commitFirst(job, shown, "-A", branchOff) : Option.none<string>();
			if (Option.isSome(first)) {
				return Option.some(
					`HEAD no longer holds the local commit of a change still in flight (${shownCommits(lost)}), so okfit will not update the pull request; ${first.value}`,
				);
			}
			const away = localBeyond.filter((commit) => !known.has(commit));
			if (away.length === 0) return Option.none<string>();
			return Option.some(
				`${LOCAL_BRANCH} holds commits okfit did not record (${shownCommits(away)}) and the checkout is not on it, so okfit will not update the pull request: they may be the change it was opened for; ${goBack}, then submit again, which says how to keep them`,
			);
		}
		const on = branch === LOCAL_BRANCH;
		const whole = yield* wholeChange(job, file, shown, topic);
		const tip = yield* resetTip(job, file, base, held, lost);
		const refused = `HEAD holds commits okfit did not record (${shownCommits(strays)}), so okfit will not update the pull request: the change it was opened for could be lost;`;
		const found = `${refused} keep them on a branch of your own first (git -C ${shown} branch <name>), `;
		if (Option.isSome(tip)) {
			const reset = `take them back as working edits with git -C ${shown} reset ${tip.value.slice(0, 12)}, which leaves the files as they are,`;
			// A tip that is no recorded commit is the fork point: nothing in flight is a commit, so okf/local is not needed.
			if (on || (localBeyond.length === 0 && !known.has(tip.value)))
				return Option.some(`${found}${reset}${whole} then submit again`);
			if (local === tip.value) {
				return Option.some(`${found}${reset} ${goBack}, which keeps them,${whole} then submit again`);
			}
		}
		const first = yield* commitFirst(job, shown, "-u");
		if (Option.isSome(first)) return Option.some(`${refused} ${first.value}`);
		const back = `${yield* bringBack(job, file, shown, strays)}${yield* takenOut(job, file, base, shown, held.head, lost)}`;
		const bring = `then${back}${whole} submit again`;
		if (local !== undefined) return Option.some(`${found}${goBack}, ${bring}`);
		const settle = `run okfit bundles settle ${printable(job.checkout.name)}, which puts back the changes still in flight or says what to drop first`;
		const stand =
			branch === job.followed
				? `put the followed branch back to its origin with git -C ${shown} reset --keep ${base.slice(0, 12)}`
				: `switch to the followed branch${on ? `, delete ${LOCAL_BRANCH}` : ""}`;
		return Option.some(`${found}${stand} and ${settle}, ${bring}`);
	});

/**
 * {@link straysIn} for the entry `topic` on its own, before anything is measured or moved: read only and best effort,
 * none when a read fails. A commit okfit made and never recorded is not counted.
 *
 * @internal
 */
export const unrecordedIn = (job: ReadJob, file: InFlightFile, shown: string, topic: string) =>
	Effect.gen(function* () {
		const base = yield* fetchedBase(job);
		if (Option.isNone(base)) return Option.none<string>();
		const { adopted, ambiguous } = yield* readAdoption({ ...job, base: base.value }, file);
		if (ambiguous.length > 0) return Option.none<string>();
		const now = { ...file, entries: withAdopted(file, adopted) };
		return yield* straysIn(job, now, base.value, shown, topic, yield* beyondBase(job, base.value));
	}).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/** The record's entries, the adopted ones with the commit okfit made for each. */
const withAdopted = (file: InFlightFile, adopted: Adoption["adopted"]): ReadonlyArray<InFlightEntry> => {
	const recorded = new Map(adopted);
	return file.entries.map((each, at) => recorded.get(at) ?? each);
};

/**
 * Where the entry's change is in the checkout, which decides what the push carries: its recorded local commit, or none
 * (its edits are all working changes). Every commit `HEAD` or `okf/local` holds beyond the base must be one
 * okfit recorded, and the entry's recorded local commit must still be there; otherwise a refusal message, and nothing is
 * pushed: a record that says the change is in the working tree while `HEAD` holds a commit okfit does not know would push
 * the pull request without its change. A retired commit never gets here: submit's settle step finishes the move it stands for first, or
 * refuses.
 */
const sourceOf = (job: SettleJob, file: InFlightFile, entry: InFlightEntry, base: string, shown: string) =>
	Effect.gen(function* () {
		const held = yield* beyondBase(job, base);
		const strays = yield* straysIn(job, file, base, shown, entry.topic, held);
		if (Option.isSome(strays)) return Result.fail(strays.value);
		if (entry.localCommit !== "" && !held.beyond.includes(entry.localCommit)) {
			return Result.fail(alreadyFollowed(job.checkout.name, entry.topic));
		}
		return Result.succeed(entry.localCommit === "" ? Option.none<string>() : Option.some(entry.localCommit));
	});

/**
 * Whether the next foreground settle finishes a move that failed after the push of an entry with no local commit: only
 * when the switch was made, since the commit okfit built is then in the checkout and adopted. Read from the record as
 * the move left it; `false` when that cannot be read.
 */
const settleFinishes = (job: SettleJob, base: string, topic: string) =>
	Effect.gen(function* () {
		const file = yield* (yield* InFlightRecord).read(job.gitDir);
		const { adopted } = yield* readAdoption({ ...job, base }, file);
		return adopted.some(([, entry]) => entry.topic === topic);
	}).pipe(Effect.orElseSucceed(() => false));

/**
 * Settle's checkout moves over `file`, on `base`: the same rebuild, record writes, retired-commit removal and Resolve of
 * an entry that no longer carries as a foreground settle makes.
 */
const movesFor = (input: UpdateInput, file: InFlightFile, base: string) =>
	Effect.gen(function* () {
		const job = { ...input.job, base };
		const run: SettleRun = {
			job,
			mode: "foreground",
			signInBackground: true,
			signTimeoutMillis: 0,
			ledger: yield* makeLedger(job.gitDir, file, true),
			scrub: input.scrub,
			// The moves make no commit that is signed.
			signing: Effect.succeed(job.signing),
			// Submit has already proven that `HEAD` holds every recorded local commit.
			untrusted: new Set(),
		};
		return checkoutMoves(run, recordedCommits(file), invalidIndexes(job, file));
	});

const NO_COMMIT = "the followed branch's commit could not be read in the checkout";

/** The command that takes `HEAD` back to a branch okfit moves, when it is on another: the only thing in the way then. */
const wayBack = (job: SettleJob, shown: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const branch = Option.getOrUndefined(yield* git.currentBranch(job.dir));
		if (branch === LOCAL_BRANCH || branch === job.followed) return undefined;
		const local = yield* git.refExists(job.dir, `refs/heads/${LOCAL_BRANCH}`);
		return `git -C ${shellWord(printable(shown))} switch ${local ? LOCAL_BRANCH : shellWord(printable(job.followed))}`;
	}).pipe(
		inCheckout,
		Effect.orElseSucceed(() => undefined),
	);

/** The pull request's title, best effort: whether GitHub took it within ten seconds. The push already happened. */
const retitlePull = (pr: number, title: string) =>
	Effect.gen(function* () {
		yield* (yield* PullRequest).update(pr, { title });
		return true;
	}).pipe(
		Effect.timeout("10 seconds"),
		Effect.orElseSucceed(() => false),
	);

/**
 * Updates the pull request of an entry settle marked needs-resolution with the agent's working edits: its resolution of
 * a conflict, or its fix for a failed check.
 *
 * @remarks
 * The entry is vetted first (`validateEntry`). Then the checkout is measured against the followed branch's fetched
 * tip: a commit okfit made for an entry and never recorded is recorded (`readAdoption`; several for one entry are
 * `Refused` `checkout-moved`), then every commit `HEAD` holds beyond it must be one okfit recorded, and the entry's own
 * recorded commit must be there, else `Refused` `checkout-moved` and nothing is pushed. A push always holds the pull
 * request's change: when the entry has a local commit, the push is that commit's change with the working edits (the
 * fix) on top, as one commit; when it has none, the working edits are the whole change (the conflict route). The record
 * holds no retired commit
 * here: submit's settle step finishes an earlier update's move first, or refuses. The push goes only through settle's
 * `rebuildEntry`, so every lease guard runs.
 *
 * `Pushed`: the entry gets the new pushed commit, `state` `open`, no reason or conflict paths and every count at 0, and
 * its local commit (when it had one) joins the record's `retired` list, all written before the checkout is rebuilt by
 * settle's own `rebuild` move (every entry kept, this one built from the pushed commit; one that no longer carries is
 * resolved in the same run, this one from its retired commit). A rebuild that fails leaves the retired commit
 * recorded: the move is then unfinished, and the next foreground settle finishes it before anything else. An entry
 * that had no local commit retires none, so a rebuild that fails before its switch leaves nothing to finish:
 * `editsStay`. The commit's
 * subject is `title`; the pull request's title is asked for last, and one GitHub did not confirm is `titleKept`, never a
 * failure. No other answer sends a title. `Conflict` (the base moved again): nothing pushed, and the checkout is
 * resolved onto the new base the way settle's Resolve does; a Resolve that cannot be made is `Failed` (nothing pushed,
 * the entry still marked), and its message says whether the checkout may have moved: a switch that fails in its last
 * step, or an index reset after it, leaves the files changed, and the next settle puts back the edits they lack.
 * With no local commit, working edits that lack a part of the pushed change push nothing (`Refused`
 * `change-incomplete`), unless `confirmRemoved`: then `Updated.removed` names every file whose change left.
 * Every other answer pushes nothing and moves nothing: `Invalid`, `NothingToSubmit`, a `Refused` of its own for
 * `Foreign`, `InQueue` and `NotOpen`, `Failed` for signing. A record entry is never added: the one entry for the topic
 * is rewritten in place.
 *
 * @internal
 */
export const updateMarked = (input: UpdateInput) =>
	Effect.gen(function* () {
		const { job, index, edits } = input;
		const name = job.checkout.name;
		const refused = (
			code: "change-incomplete" | "checkout-moved" | "foreign-commit" | "in-merge-queue" | "pull-request-not-open",
			message: string,
		) => ({ _tag: "Refused", checkout: name, code, message }) satisfies SubmitOutcome;
		yield* validateEntry(job, input.file.entries[index] as InFlightEntry);
		const measured = yield* fetchedBase(job);
		if (Option.isNone(measured)) return refused("checkout-moved", NO_BASE);
		// The settle step has normally recorded a stopped run's commit already; it matters when that step failed.
		const { adopted, ambiguous } = yield* readAdoption({ ...job, base: measured.value }, input.file);
		if (ambiguous[0] !== undefined) return refused("checkout-moved", ambiguous[0].message);
		const file: InFlightFile = { ...input.file, entries: withAdopted(input.file, adopted) };
		if (adopted.length > 0) yield* (yield* InFlightRecord).write(job.gitDir, file);
		const entry = file.entries[index] as InFlightEntry;
		const source = yield* sourceOf(job, file, entry, measured.value, input.shown);
		if (Result.isFailure(source)) return refused("checkout-moved", source.failure);
		const extra = yield* editsPatch(job.checkout, edits);
		// The push holds the pull request's change: from the entry's local commit, with the working edits (the fix) on top,
		// or, when it has none, from the working edits alone (they are the whole change).
		const rebuilt = yield* rebuildEntry(
			job,
			Option.match(source.success, { onNone: () => entry, onSome: (commit) => ({ ...entry, localCommit: commit }) }),
			{
				extra: Option.some(extra),
				withEntry: Option.isSome(source.success),
				mayRemove: input.confirmRemoved,
				title: input.title,
			},
		);
		switch (rebuilt._tag) {
			case "Pushed": {
				const updated: InFlightEntry = {
					...entry,
					localCommit: "",
					paths: [...new Set([...entry.paths, ...edits.paths])].sort(),
					pushedCommit: Option.some(rebuilt.pushedCommit),
					state: "open",
					reason: Option.none(),
					conflictPaths: [],
					repairs: 0,
					requeues: 0,
					rejections: 0,
					attemptedCommit: Option.none(),
					replaced: [...(entry.replaced ?? []), ...Option.toArray(entry.pushedCommit)].slice(-REPLACED_MAX),
				};
				// Recorded before the checkout moves: with no local commit the entry's change reads from the pushed commit, and
				// its old local commit stays recorded (retired) until the finishing rebuild has made the new one.
				const next: InFlightFile = {
					...file,
					entries: file.entries.map((each, at) => (at === index ? updated : each)),
					retired: [
						...file.retired,
						...Option.toArray(source.success)
							.filter((commit) => !file.retired.some((item) => item.commit === commit))
							.map((commit) => ({ topic: entry.topic, commit })),
					],
				};
				yield* (yield* InFlightRecord).write(job.gitDir, next);
				// The push and the record stand, so a base that cannot be read leaves only the move unfinished.
				const base = yield* fetchedBase(job).pipe(Effect.orElseSucceed(() => Option.none<string>()));
				let moved = false;
				if (Option.isSome(base)) {
					const moves = yield* movesFor(input, next, base.value);
					// The pushed commit, in the object store already, is the change the new local commit is built from.
					yield* moves.rebuild(index, {
						as: { ...updated, localCommit: rebuilt.pushedCommit },
						from: source.success,
					});
					moved = moves.done().outcomes.get(index)?._tag !== "Failed";
				}
				// A retired commit is what a settle finishes from; the conflict route left none.
				const finishes =
					moved ||
					Option.isSome(source.success) ||
					(Option.isSome(base) && (yield* settleFinishes(job, base.value, entry.topic)));
				// Last, so that a request GitHub never answers leaves nothing unfinished: the push, the record and the move are done.
				const titled = input.title.trim() === "" || (yield* retitlePull(shownPr(entry), input.title));
				return {
					_tag: "Updated",
					checkout: name,
					pr: shownPr(entry),
					branch: entry.branch,
					paths: edits.paths,
					checkoutMoved: moved,
					...(finishes ? {} : { editsStay: true as const }),
					...(titled ? {} : { titleKept: true as const }),
					...(rebuilt.removed.length === 0 ? {} : { removed: rebuilt.removed.map(printable) }),
				} satisfies SubmitOutcome;
			}
			case "Conflict": {
				// The base moved again: the checkout is resolved onto it as settle's Resolve does, so the agent sees where.
				const paths = rebuilt.paths.map(printable);
				const base = yield* fetchedBase(job);
				// The entry carried back is the change as HEAD holds it: its own local commit, or its working edits.
				const moves = Option.isSome(base) ? yield* movesFor(input, file, base.value) : undefined;
				// What a switch changes, and the backups it leaves; a read that fails counts as a change. The backups alone do not
				// tell: when the fix is a new file, the move leaves it in place and no backup is reported, yet HEAD has moved.
				const place = Effect.gen(function* () {
					const { head, changed, index: entries } = yield* readStateIn(job).pipe(inCheckout);
					return JSON.stringify([head, changed, entries, yield* stoppedBackups(job)]);
				}).pipe(Effect.option);
				const was = yield* place;
				if (moves !== undefined) yield* moves.run([{ _tag: "Resolve", index, paths }]);
				if (moves?.done().outcomes.get(index)?._tag !== "NeedsResolution") {
					const now = yield* place;
					const still = Option.isSome(was) && Option.isSome(now) && was.value === now.value;
					const outcome = moves?.done().outcomes.get(index);
					const reason = outcome?._tag === "Failed" ? outcome.message : NO_COMMIT;
					const message = still ? notMoved(reason, yield* wayBack(job, input.shown)) : stoppedMessage(name);
					return { _tag: "Failed", checkout: name, operation: "checkout", message } satisfies SubmitOutcome;
				}
				return { _tag: "Conflict", checkout: name, paths } satisfies SubmitOutcome;
			}
			case "Incomplete":
				return refused("change-incomplete", incompleteMessage(name, entry.topic, input.title, rebuilt.paths));
			case "Invalid":
				return { _tag: "Invalid", checkout: name, verdict: rebuilt.verdict } satisfies SubmitOutcome;
			case "Nothing":
				return {
					_tag: "NothingToSubmit",
					checkout: name,
					notCarried: edits.notCarried,
					alreadyOn: Option.some({ branch: job.followed, paths: edits.paths }),
					// The entry stays marked, and `validateEntry` checked its topic.
					dropTopic: entry.topic,
				} satisfies SubmitOutcome;
			case "Foreign":
				return refused("foreign-commit", foreignMessage(name, entry.topic));
			case "InQueue":
				return refused("in-merge-queue", IN_QUEUE);
			case "NotOpen":
				return refused("pull-request-not-open", NOT_OPEN);
			case "SigningUnavailable":
				return { _tag: "Failed", checkout: name, operation: "sign", message: SIGNING } satisfies SubmitOutcome;
		}
	});
