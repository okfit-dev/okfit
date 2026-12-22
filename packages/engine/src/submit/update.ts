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
import { cleanTip, comesBack, readAdoption, replacedIn, shownCommits } from "../settle/trust.js";
import type { CheckoutEdits } from "./edits.js";
import { OBJECT_ID, editsPatch, failWith, inCheckout, printable } from "./edits.js";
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
/**
 * The recorded local commit is not beyond the followed branch. Submit's own check of the checkout runs just before and
 * has refused one `HEAD` lacks, so the only case left is that the followed branch already holds it.
 */
const alreadyFollowed = (checkout: string, topic: string): string =>
	`the followed branch already holds the local commit okfit recorded for this change, so okfit has nothing to update the pull request with; dropping the entry is the user's call: okfit bundles settle ${printable(checkout)} --drop ${topic}, then submit your edits under a new topic`;
const NOT_MOVED =
	"the change still conflicts with the followed branch, and okfit could not move the checkout onto it to show where; nothing was pushed and the checkout was left as it is: submit again";
/** A Resolve that failed once it may have changed the checkout: the edits it lacks are in a backup the settle names. */
const stoppedMessage = (checkout: string): string =>
	`the change still conflicts with the followed branch, and okfit stopped while it moved the checkout onto it, so the files there may have changed; nothing was pushed; run okfit bundles settle ${printable(checkout)}, which names any backup holding edits the checkout lacks, and bring back what is missing before you submit again`;

/** What an update needs beyond the settle job: the record as read under the lock, the entry's index, the edits. */
export interface UpdateInput {
	readonly job: SettleJob;
	readonly file: InFlightFile;
	readonly index: number;
	readonly edits: CheckoutEdits;
	/** The new commit's subject and the pull request's new title; blank keeps both. */
	readonly title: string;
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
 * The commit `HEAD` can be put back to with a mixed reset so that what the user committed is working edits again: it
 * holds every recorded commit of a change in flight and none okfit did not record. None when there is no such commit,
 * or when that cannot be read.
 *
 * @remarks
 * A recorded commit `HEAD` lost counts only when one of `HEAD`'s own commits replaces it, as an amend does
 * ({@link replacedIn}): the files then hold its change, as the user left it. Without one there is no commit to go back
 * to: work begun on the followed branch never held that change, so a reset would make its undoing a working edit and an
 * update would push that. The lost commit has to be okfit's own, as a settle that puts it back requires. The commit gone
 * back to must also leave the followed branch where `HEAD` does; from an older one, that branch's newer changes would
 * read as the user's edits.
 */
const resetTip = (
	job: ReadJob,
	file: InFlightFile,
	base: string,
	{ head, beyond }: { readonly head: string; readonly beyond: ReadonlyArray<string> },
) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const known = recordedCommits(file);
		const fork = yield* git.mergeBaseOption(job.dir, base, head);
		if (Option.isNone(fork)) return Option.none<string>();
		const must = beyond.filter((commit) => known.has(commit));
		const own = beyond.filter((commit) => !known.has(commit));
		for (const entry of file.entries) {
			const commit = entry.localCommit;
			if (commit === "" || must.includes(commit)) continue;
			if (!OBJECT_ID.test(commit) || !(yield* comesBack(job.dir, entry))) return Option.none<string>();
			// One the followed branch already holds needs no putting back.
			if (Option.contains(yield* git.mergeBaseOption(job.dir, commit, base), commit)) continue;
			if (!(yield* replacedIn(job.dir, entry, own))) return Option.none<string>();
			must.push(commit);
		}
		const tip = yield* cleanTip(job.dir, base, [...must, fork.value], known, must);
		if (Option.isNone(tip)) return tip;
		const leaves = yield* git.mergeBaseOption(job.dir, base, tip.value);
		return Option.contains(leaves, fork.value) ? tip : Option.none<string>();
	}).pipe(
		inCheckout,
		Effect.orElseSucceed(() => Option.none<string>()),
	);

/**
 * Why an update is refused while `HEAD` or `okf/local` holds commits the record does not name, and a way out that loses
 * none of them: they may be the resolution itself, committed by hand. None when both hold only recorded ones.
 *
 * @remarks
 * Saved on a branch first: a reset moves the branch `HEAD` is on. Then the mixed reset to {@link resetTip}, which keeps
 * every file as it is and makes their change working edits, which is what an update pushes. On another branch than
 * `okf/local` that reset is offered only when the update can go on from there: `okf/local` holds nothing, or stands on
 * that same commit, so that returning to it changes no file. Otherwise the user returns to `okf/local`, or, without one
 * to return to, a settle puts the recorded commits back; what theirs change is then brought back by hand. When only
 * `okf/local` holds such commits, the user is sent back to it alone, where the next submit gives the rest.
 */
const straysIn = (
	job: ReadJob,
	file: InFlightFile,
	base: string,
	shown: string,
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
		if (strays.length === 0) {
			const away = localBeyond.filter((commit) => !known.has(commit));
			if (away.length === 0) return Option.none<string>();
			return Option.some(
				`${LOCAL_BRANCH} holds commits okfit did not record (${shownCommits(away)}) and the checkout is not on it, so okfit will not update the pull request: they may be the change it was opened for; ${goBack}, then submit again, which says how to keep them`,
			);
		}
		const on = branch === LOCAL_BRANCH;
		const tip = yield* resetTip(job, file, base, held);
		const found = `HEAD holds commits okfit did not record (${shownCommits(strays)}), so okfit will not update the pull request: the change it was opened for could be lost; keep them on a branch of your own first (git -C ${shown} branch <name>), `;
		if (Option.isSome(tip)) {
			const reset = `take them back as working edits with git -C ${shown} reset ${tip.value.slice(0, 12)}, which leaves the files as they are,`;
			// A tip that is no recorded commit is the fork point: nothing in flight is a commit, so okf/local is not needed.
			if (on || (localBeyond.length === 0 && !known.has(tip.value)))
				return Option.some(`${found}${reset} then submit again`);
			if (local === tip.value) {
				return Option.some(`${found}${reset} ${goBack}, which keeps them, then submit again`);
			}
		}
		const bring = "then bring what your commits change back into the files and submit again";
		if (local !== undefined) return Option.some(`${found}${goBack}, ${bring}`);
		const settle = `run okfit bundles settle ${printable(job.checkout.name)}, which puts back the changes still in flight or says what to drop first`;
		const stand =
			branch === job.followed
				? `put the followed branch back to its origin with git -C ${shown} reset --keep ${base.slice(0, 12)}`
				: `switch to the followed branch${on ? `, delete ${LOCAL_BRANCH}` : ""}`;
		return Option.some(`${found}${stand} and ${settle}, ${bring}`);
	});

/**
 * {@link straysIn} on its own, before anything is measured or moved: read only and best effort, none when a read
 * fails. A commit okfit made and never recorded is not counted.
 *
 * @internal
 */
export const unrecordedIn = (job: ReadJob, file: InFlightFile, shown: string) =>
	Effect.gen(function* () {
		const base = yield* fetchedBase(job);
		if (Option.isNone(base)) return Option.none<string>();
		const { adopted, ambiguous } = yield* readAdoption({ ...job, base: base.value }, file);
		if (ambiguous.length > 0) return Option.none<string>();
		const now = { ...file, entries: withAdopted(file, adopted) };
		return yield* straysIn(job, now, base.value, shown, yield* beyondBase(job, base.value));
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
		const strays = yield* straysIn(job, file, base, shown, held);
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
 * step, or an index reset after it, leaves the files changed, and the next settle names a backup of edits they lack.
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
			code: "checkout-moved" | "foreign-commit" | "in-merge-queue" | "pull-request-not-open",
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
			{ extra: Option.some(extra), withEntry: Option.isSome(source.success), title: input.title },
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
					const message = still ? NOT_MOVED : stoppedMessage(name);
					return { _tag: "Failed", checkout: name, operation: "checkout", message } satisfies SubmitOutcome;
				}
				return { _tag: "Conflict", checkout: name, paths } satisfies SubmitOutcome;
			}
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
