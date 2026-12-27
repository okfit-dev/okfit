import { Effect, Option, Result } from "effect";
import { failureText } from "../failureText.js";
import { OBJECT_ID, printable } from "../submit/edits.js";
import type { InFlightEntry, RetiredCommit } from "../submit/inflight.js";
import { shownPr, shownTopic } from "../submit/inflight.js";
import { unpin } from "./carried.js";
import type { CheckoutPlan, CheckoutResult, DropPlan, SavedDrop } from "./checkout.js";
import { CheckoutNotBuilt, dropPatchPathFor, patchPathFor, rebuildCheckout, saveDropped } from "./checkout.js";
import type { SettleRun, Step } from "./entry.js";
import type { SettleOutcome } from "./outcome.js";
import { REASONS } from "./outcome.js";
import { awaitsMove, heldBeyondBase, latestLocal, namesEntry, okfitMade } from "./trust.js";

/**
 * How one entry is rebuilt by a `rebuild` move: `as` (the entry with its pushed commit as `localCommit`, the change its
 * new local commit is built from) and `from`, the commit holding the change as the checkout's commits have it, which a
 * Resolve carries back when `as` no longer carries: the retired one while the checkout has it, the fixes being working
 * edits then, and the pushed one once a switch put the fixes into a commit.
 */
interface Rebuilt {
	readonly as: InFlightEntry;
	readonly from: Option.Option<string>;
}

/**
 * A commit the checkout holds and the record names (a retired one, or a `built` one) whose entry is gone.
 *
 * @internal
 */
export interface Orphan extends RetiredCommit {
	/** What a report shows and a drop names it by: its topic, or `#<n>`. */
	readonly shown: string;
}

/**
 * One switch of the checkout: entries dropped, every merged entry landed at once, one withdrawn, one resolved (from
 * `from` when the change is a retired commit), or every entry kept and rebuilt with the ones in `replace` built from
 * their pushed commit: the move that finishes an update. A rebuild also drops the entries in `drops`, and a drop or a
 * rebuild may carry `orphans`: each one's change is saved, and its item leaves the record last. While the checkout
 * holds an orphan no other move may be made: a commit the record names passes the stray check, so such a move would
 * leave it on no branch with its change unsaved.
 */
type Move =
	| {
			readonly kind: "drop";
			readonly indexes: ReadonlyArray<number>;
			readonly orphans: ReadonlyArray<Orphan>;
	  }
	| {
			readonly kind: "rebuild";
			readonly replace: ReadonlyMap<number, Rebuilt>;
			readonly drops: ReadonlyArray<number>;
			/** Entries of `replace` a drop follows for: one that no longer carries is left as it is, never resolved. */
			readonly leaving: ReadonlySet<number>;
			readonly orphans: ReadonlyArray<Orphan>;
	  }
	| { readonly kind: "land"; readonly indexes: ReadonlyArray<number> }
	| { readonly kind: "withdraw"; readonly index: number }
	| {
			readonly kind: "resolve";
			readonly index: number;
			readonly paths: ReadonlyArray<string>;
			readonly reason: string;
			readonly from?: string;
	  };

/**
 * What the checkout moves came to: an outcome for each entry a move was for, and the checkout-level lists the
 * report carries (all printable).
 *
 * @internal
 */
export interface MovesDone {
	readonly outcomes: ReadonlyMap<number, SettleOutcome>;
	/** An outcome for each orphan a move carried or failed to, by its commit. */
	readonly orphans: ReadonlyMap<string, SettleOutcome>;
	readonly saved: ReadonlyArray<string>;
	readonly unapplied: ReadonlyArray<string>;
	readonly leftover: ReadonlyArray<string>;
	readonly overwrittenGenerated: ReadonlyArray<string>;
}

const indexesOf = (move: Move): ReadonlyArray<number> =>
	move.kind === "land" || move.kind === "drop"
		? move.indexes
		: move.kind === "rebuild"
			? [...move.replace.keys(), ...move.drops]
			: [move.index];

/** The entries a move forgets, each one's change saved first. */
const dropsOf = (move: Move): ReadonlyArray<number> =>
	move.kind === "drop" ? move.indexes : move.kind === "rebuild" ? move.drops : [];

const orphansOf = (move: Move): ReadonlyArray<Orphan> =>
	move.kind === "drop" || move.kind === "rebuild" ? move.orphans : [];

/** How an orphan's change is saved: as a dropped entry of its topic, one with no pull request. */
const orphanDrop = (gitDir: string, { topic, commit }: Orphan): DropPlan => {
	const entry: InFlightEntry = {
		topic,
		branch: "",
		pr: Option.none(),
		localCommit: commit,
		paths: [],
		submittedAt: "",
		pushedCommit: Option.none(),
		state: "open",
		reason: Option.none(),
		conflictPaths: [],
		repairs: 0,
		requeues: 0,
		rejections: 0,
		attemptedCommit: Option.none(),
	};
	return { entry, patchPath: dropPatchPathFor(gitDir, entry), sources: [commit] };
};

/**
 * What a drop saves an entry from: its commits in the order to try (none for an entry whose edits are working changes),
 * and its local commit when nothing shows okfit made it (it carries neither of the entry's trailers).
 */
interface DropSources {
	readonly commits: ReadonlyArray<string>;
	readonly foreign: string | undefined;
}

/** The outcome of a drop that ran, `saved` being the patch it wrote, if any. */
const droppedOutcome = (
	topic: string,
	sources: DropSources | undefined,
	saved: SavedDrop | undefined,
): SettleOutcome => ({
	_tag: "Dropped",
	topic,
	patch: Option.map(Option.fromNullishOr(saved), ({ name }) => printable(name)),
	...(saved === undefined && sources !== undefined && sources.commits.length > 0 ? { unsaved: true } : {}),
	...(saved !== undefined && saved.commit === sources?.foreign ? { from: saved.commit } : {}),
});

/** The moves the foreground steps call for: the landings together first, then each withdrawal, then each resolution. */
const movesOf = (steps: ReadonlyArray<Step>): Array<Move> => {
	const lands = steps.flatMap((step) => (step._tag === "Land" ? [step.index] : []));
	return [
		...(lands.length > 0 ? [{ kind: "land", indexes: lands } as const] : []),
		...steps.flatMap((step) => (step._tag === "Withdraw" ? [{ kind: "withdraw", index: step.index } as const] : [])),
		...steps.flatMap((step) =>
			step._tag === "Resolve"
				? [{ kind: "resolve", index: step.index, paths: step.paths, reason: REASONS.conflict } as const]
				: [],
		),
	];
};

/**
 * The checkout moves of one foreground run, under the lock the caller holds. Make `drops` first with
 * {@link CheckoutMoves.drop}, then the steps' moves with {@link CheckoutMoves.run}; {@link CheckoutMoves.done} has what
 * they came to.
 *
 * @internal
 */
export interface CheckoutMoves {
	/**
	 * Drops entries with no checkout move: each patch saved, then the entry removed from the record. Only for entries
	 * whose commit the checkout does not hold. A failure is that entry's `Failed` outcome: it stays in the record, and
	 * neither the other entries nor a later move are held back.
	 */
	readonly forget: (
		indexes: ReadonlyArray<number>,
	) => Effect.Effect<void, never, Effect.Services<ReturnType<typeof rebuildCheckout>>>;
	/**
	 * Drops the entries at `indexes` in one move; one that left the record already is passed over. An entry whose
	 * update's move is unfinished is saved from its pushed commit, else from its retired one. A drop runs after a failed
	 * {@link CheckoutMoves.finish} too: that failure stops every other move of the run, not this one. `orphans`, the ones
	 * still in the record, go in the same move; it always switches the checkout then.
	 */
	readonly drop: (
		indexes: ReadonlyArray<number>,
		orphans?: ReadonlyArray<Orphan>,
	) => Effect.Effect<void, never, Effect.Services<ReturnType<typeof rebuildCheckout>>>;
	readonly run: (
		steps: ReadonlyArray<Step>,
	) => Effect.Effect<void, never, Effect.Services<ReturnType<typeof rebuildCheckout>>>;
	/**
	 * Rebuilds the checkout keeping every entry, the one at `index` built from `as` (an update's move right after its
	 * push); an entry that no longer carries is resolved in the same run, the updated one from `from`. Only a failure
	 * leaves an outcome for `index` (`Failed`).
	 */
	readonly rebuild: (
		index: number,
		rebuilt: Rebuilt,
	) => Effect.Effect<void, never, Effect.Services<ReturnType<typeof rebuildCheckout>>>;
	/**
	 * Finishes the move an update could not make after its push: the same `rebuild`, each entry of a retired commit's
	 * topic built from its pushed commit. `true` when no update is left to finish afterwards (nothing to finish
	 * included); `false` when it could not be planned or made, and nothing else may move the checkout in this run.
	 *
	 * `drops` are the entries the run drops next. With a move to make they leave in it: one kept and no longer carried
	 * would be resolved, its change then working edits no drop can save. Only an entry whose own update is unfinished
	 * stays, since the rebuild is what takes the edits its update pushed out of the working changes; when it no longer
	 * carries it is not resolved, and its retired commit does not count as left to finish. The caller drops it.
	 *
	 * `orphans` must be every one the checkout holds: the same move saves their changes and takes them out, and is made
	 * for them and the `drops` alone when no update is left to finish.
	 */
	readonly finish: (
		drops?: ReadonlyArray<number>,
		orphans?: ReadonlyArray<Orphan>,
	) => Effect.Effect<boolean, never, Effect.Services<ReturnType<typeof rebuildCheckout>>>;
	readonly done: () => MovesDone;
}

/**
 * Makes the checkout moves a foreground run calls for, one `rebuildCheckout` each: Drop (entries forgotten, each
 * change saved as a patch from the first of its commits that can be read), Land (the merged entries dropped), Withdraw (the entry saved as a patch and dropped)
 * and Resolve (the entry carried back as working changes with conflict markers, marked `needs-resolution` with an
 * empty `localCommit`).
 *
 * @remarks
 * Before each switch, the local commits it makes (`built`) and every path about to be applied again (`conflicted`) are
 * recorded, so a stop at any later point leaves no commit of okfit's and no file holding markers unrecorded. After
 * each move, in order: the conflicted list is narrowed to the paths that hold markers, the kept entries' new local
 * commits are written in one write, `built` is emptied, then the moved entries' own changes, then the retired commits
 * the move finished leave. An entry a move could not carry
 * (`notCarried`) is resolved in the same run. While an entry in `invalid` is in the record (one that fails
 * `validateEntry`, which `rebuildCheckout` refuses to keep, or whose recorded local commit is not trusted), no move but
 * a drop is made: each entry that wanted one is `Failed` `blocked`. A move that fails (`CheckoutNotBuilt`: nothing moved; a `MountGitError` after the switch: the
 * edits are in the work tree, or in a backup that still says its move stopped) leaves its entries in the record as they were and reports `Failed`; no further move is
 * made in this run. Nothing under the git directory's `okfit-settle/` is ever removed here.
 *
 * @internal
 */
export const checkoutMoves = (
	run: SettleRun,
	recorded: ReadonlySet<string>,
	invalid: ReadonlySet<number>,
): CheckoutMoves => {
	const { job, ledger, scrub } = run;
	const known = new Set(recorded);
	const blocked = new Set(invalid);
	const outcomes = new Map<number, SettleOutcome>();
	const orphaned = new Map<string, SettleOutcome>();
	const saved = new Set<string>();
	const unapplied = new Set<string>();
	const leftover = new Set<string>();
	const overwritten = new Set<string>();
	let stopped = false;
	/** Whether the last move got its edits back, or into a backup, before the run failed to record it. */
	let back = false;

	const topicAt = (index: number) => {
		const entry = ledger.at(index);
		return entry === undefined ? `#${index + 1}` : shownTopic(entry, index);
	};
	const failed = (index: number, operation: string, message: string) =>
		outcomes.set(index, { _tag: "Failed", topic: topicAt(index), operation, message });
	/** A move that was not made, or not finished: the same failure for every entry and orphan it was for. */
	const failMove = (move: Move, operation: string, message: string) => {
		// An entry a drop already took out of the record stays `Dropped`, whatever failed after its write.
		for (const index of indexesOf(move)) {
			if (outcomes.get(index)?._tag !== "Dropped") failed(index, operation, message);
		}
		for (const { commit, shown } of orphansOf(move)) {
			orphaned.set(commit, { _tag: "Failed", topic: shown, operation, message });
		}
	};
	const entryAt = (index: number) => ledger.at(index) as InFlightEntry;
	/** The retired commit of an entry whose update's move is unfinished, else none. */
	const unfinishedCommit = (index: number): string | undefined => {
		const entry = entryAt(index);
		return awaitsMove(entry) ? ledger.file().retired.findLast((item) => item.topic === entry.topic)?.commit : undefined;
	};
	/**
	 * What the entry at `index` is saved from when it is dropped: its local commit first when okfit made it, or when the
	 * drop's move takes it out of the checkout (someone else's work, then only in the reflog); else its pushed one first,
	 * since a record can name any commit, one of the followed branch included. An unfinished update's entry has no local
	 * commit: its pushed one holds the whole change the pull request has, its retired one the change before that push.
	 */
	const sourcesOf = (index: number) =>
		Effect.gen(function* () {
			const entry = entryAt(index);
			const local = entry.localCommit;
			if (local === "") {
				const retired = unfinishedCommit(index);
				const pushed = Option.toArray(Option.filter(entry.pushedCommit, (commit) => OBJECT_ID.test(commit)));
				return {
					commits: retired === undefined ? [] : [...new Set([...pushed, retired])],
					foreign: undefined,
				} satisfies DropSources;
			}
			const own = yield* okfitMade(job, entry, local);
			const localFirst = own || (yield* heldBeyondBase(job, local));
			const pushed = Option.toArray(entry.pushedCommit);
			return {
				commits: [...new Set(localFirst ? [local, ...pushed] : [...pushed, local])],
				foreign: own || (yield* namesEntry(job, entry, local)) ? undefined : local,
			} satisfies DropSources;
		});
	/** Which step a failed move or drop failed in, as an outcome's `operation`. */
	const operationOf = (error: { readonly _tag: string; readonly operation?: string }): string =>
		error instanceof CheckoutNotBuilt
			? "checkout"
			: error._tag === "MountGitError"
				? (error.operation ?? "checkout")
				: "record";

	/** The record's changes after a move (`switched`: it switched the checkout). `sources`: a drop's, by index. */
	const record = (
		move: Move,
		keep: ReadonlyArray<number>,
		result: CheckoutResult,
		switched: boolean,
		sources: ReadonlyMap<number, DropSources>,
	) =>
		Effect.gen(function* () {
			// A drop's entries with a commit to save, in the plan's order: what `result.dropped` answers in turn.
			const drops = dropsOf(move);
			const saving = drops.filter((i) => (sources.get(i)?.commits.length ?? 0) > 0);
			const retiredOf = (topics: ReadonlyArray<string>) =>
				ledger
					.file()
					.retired.filter((item) => topics.includes(item.topic))
					.map((item) => item.commit);
			// A dropped unfinished entry's retired commit leaves with it: the drop's own switch left that commit out of
			// `HEAD`. Any other entry's topic may be an orphan's too, which only its own drop takes.
			const droppedRetired = retiredOf(
				drops.flatMap((i) => {
					const entry = ledger.at(i);
					return entry !== undefined && awaitsMove(entry) ? [entry.topic] : [];
				}),
			);
			const commits = result.localCommits.flatMap(({ topic, commit }) => {
				const index = keep.find((at) => ledger.at(at)?.topic === topic);
				const entry = index === undefined ? undefined : ledger.at(index);
				return index === undefined || entry === undefined ? [] : [[index, { ...entry, localCommit: commit }] as const];
			});
			for (const [, entry] of commits) known.add(entry.localCommit);
			// First of all: the paths listed before the switch are narrowed to the ones that hold markers now.
			yield* ledger.addConflicted(result.baselines);
			yield* ledger.updateAll(commits);
			// The commits recorded before the switch are now the kept entries' own, and `HEAD` holds no earlier one.
			if (switched) yield* ledger.clearBuilt();
			for (const index of indexesOf(move)) {
				const entry = ledger.at(index);
				if (entry === undefined) continue;
				const base = { topic: shownTopic(entry, index), pr: shownPr(entry) };
				if (drops.includes(index)) {
					// A write that fails leaves the entry in the record on disk, so it goes back into the ledger too.
					yield* ledger.remove(index).pipe(Effect.tapError(() => ledger.update(index, entry).pipe(Effect.ignore)));
					blocked.delete(index);
					outcomes.set(index, droppedOutcome(base.topic, sources.get(index), result.dropped[saving.indexOf(index)]));
					continue;
				}
				switch (move.kind) {
					case "land":
						yield* ledger.remove(index);
						outcomes.set(index, { _tag: "Landed", ...base });
						break;
					case "withdraw":
						yield* ledger.remove(index);
						outcomes.set(index, {
							_tag: "Withdrawn",
							...base,
							// A withdraw move always writes its patch (`rebuildCheckout` fails otherwise).
							patch: printable(Option.getOrThrow(result.withdrawn)),
						});
						break;
					case "rebuild":
						// Its new local commit is written with the kept ones above; its retired commit goes below.
						break;
					case "resolve": {
						const paths = move.paths.length > 0 ? move.paths : result.conflicted.map(printable);
						yield* ledger.update(index, {
							...entry,
							state: "needs-resolution",
							localCommit: "",
							reason: Option.some(move.reason),
							conflictPaths: paths,
						});
						outcomes.set(index, { _tag: "NeedsResolution", ...base, reason: move.reason, paths, check: Option.none() });
					}
				}
			}
			// The one place a retired commit leaves the record: its entry's change is now in the checkout again, as the
			// new local commit the finishing rebuild made, or as the working edits its Resolve carried back from it. An
			// entry the rebuild could not carry keeps its retired commit until that Resolve has run.
			const finished =
				move.kind === "rebuild"
					? [...move.replace.keys()].flatMap((index) => {
							const topic = ledger.at(index)?.topic;
							return topic === undefined || result.notCarried.includes(topic) ? [] : [topic];
						})
					: move.kind === "resolve" && move.from !== undefined
						? Option.toArray(Option.fromNullishOr(ledger.at(move.index)?.topic))
						: [];
			// An orphan's item leaves here too, its change saved and the switch made (a `built` one left above).
			const orphans = orphansOf(move);
			yield* ledger.dropRetired([...retiredOf(finished), ...droppedRetired, ...orphans.map(({ commit }) => commit)]);
			for (const [at, { commit, shown }] of orphans.entries()) {
				const patch = result.dropped[saving.length + at];
				orphaned.set(commit, droppedOutcome(shown, { commits: [commit], foreign: undefined }, patch));
			}
		});

	/** One move: the plan, the switch, the record; queues the `notCarried` entries for Resolve. */
	const make = (move: Move, queue: Array<Move>) =>
		Effect.gen(function* () {
			if (stopped) {
				failMove(
					move,
					"checkout",
					"an earlier checkout move in this run failed, so settle moved nothing more; run settle again",
				);
				return;
			}
			// Only one move's edits can be set aside: another would take the place of ones that are not back yet.
			if (ledger.file().carried !== undefined && !back) {
				stopped = true;
				failMove(move, "checkout", NOT_BACK);
				return;
			}
			const leaving = move.kind === "rebuild" ? move.drops : indexesOf(move);
			const keep = ledger.live().filter((index) => !leaving.includes(index));
			const sources = new Map<number, DropSources>();
			for (const index of dropsOf(move)) {
				const read = yield* Effect.result(sourcesOf(index));
				if (Result.isFailure(read)) {
					stopped = true;
					failMove(move, operationOf(read.failure), printable(scrub(failureText(read.failure))));
					return;
				}
				sources.set(index, read.success);
			}
			// A drop of entries whose edits are all working changes moves nothing: they only leave the record.
			const switching =
				move.kind !== "drop" ||
				move.orphans.length > 0 ||
				[...sources.values()].some(({ commits }) => commits.length > 0);
			// Rebuilding the checkout vets every entry it keeps, so an invalid one left in place blocks the switch.
			const blocking =
				move.kind === "drop" || move.kind === "rebuild" ? keep.some((index) => blocked.has(index)) : blocked.size > 0;
			if (switching && blocking) {
				failMove(move, "blocked", REASONS.blocked);
				return;
			}
			if (!switching) {
				const written = yield* Effect.result(record(move, keep, emptyResult, false, sources));
				if (Result.isFailure(written)) {
					stopped = true;
					failMove(move, "record", printable(scrub(failureText(written.failure))));
				}
				return;
			}
			const restore = latestLocal(ledger.live().map(entryAt));
			const orphans = orphansOf(move).map(({ commit }) => commit);
			// Whether this run made again builds every kept entry anew, though the checkout lost its commit: a drop does not
			// (nothing it names is held then), unless an update's move is still to be finished. After a drop it takes one more
			// settle, without --drop, to put them back.
			const rebuilds =
				(move.kind !== "drop" && (move.kind !== "rebuild" || move.replace.size > 0)) ||
				ledger.file().retired.some(({ commit }) => !orphans.includes(commit));
			/** The commits this move recorded before its switch. */
			let pending: ReadonlyArray<string> = [];
			const plan: CheckoutPlan = {
				keep: keep.map(
					(index) => (move.kind === "rebuild" ? move.replace.get(index)?.as : undefined) ?? entryAt(index),
				),
				marked:
					move.kind === "resolve"
						? Option.some(
								move.from === undefined ? entryAt(move.index) : { ...entryAt(move.index), localCommit: move.from },
							)
						: Option.none(),
				withdraw:
					move.kind === "withdraw"
						? Option.some({ entry: entryAt(move.index), patchPath: patchPathFor(job.gitDir, entryAt(move.index)) })
						: Option.none(),
				recorded: [...known],
				...(restore === undefined ? {} : { restore }),
				waiting: rebuilds
					? []
					: keep.flatMap((index) => {
							const entry = entryAt(index);
							return entry.localCommit === "" ? [] : [{ shown: topicAt(index), entry }];
						}),
				orphans,
				drops: [
					...[...sources].flatMap(([index, { commits }]) => {
						const [first] = commits;
						if (first === undefined) return [];
						// The patch is named from the recorded commit, whichever it is read from.
						const entry = { ...entryAt(index), localCommit: entryAt(index).localCommit || first };
						return [{ entry, patchPath: dropPatchPathFor(job.gitDir, entry), sources: commits }];
					}),
					...orphansOf(move).map((orphan) => orphanDrop(job.gitDir, orphan)),
				],
				// Recorded before the switch, so a stop after it leaves no commit okfit made unrecorded.
				recordBuilt: (commits) =>
					ledger.addBuilt(commits).pipe(
						Effect.tap(() =>
							Effect.sync(() => {
								pending = commits;
								for (const commit of commits) known.add(commit);
							}),
						),
					),
				// Listed before the switch too: a stop after markers were written leaves no file holding them unlisted.
				listConflicts: ledger.listConflicts,
				recordCarried: ledger.setCarried,
			};
			back = false;
			const attempt = yield* Effect.result(
				rebuildCheckout(job, plan).pipe(
					Effect.tap(() => Effect.sync(() => (back = true))),
					Effect.tap((result) => record(move, keep, result, true, sources)),
					// Last: the edits are back, or in a backup the report names, and the move is recorded.
					Effect.tap(() => ledger.setCarried(undefined)),
					Effect.tap(() => unpin(job.dir).pipe(Effect.ignore)),
				),
			);
			if (Result.isFailure(attempt)) {
				stopped = true;
				const error = attempt.failure;
				// `CheckoutNotBuilt` is a stop before the switch: `HEAD` never held the commits this move recorded.
				if (error instanceof CheckoutNotBuilt) {
					yield* ledger.removeBuilt(pending).pipe(Effect.ignore);
					// No marker was written either, so the paths this move listed leave again.
					yield* ledger.addConflicted([]).pipe(Effect.ignore);
				} else {
					// After the switch the listing stays, and a later drop in this run builds on it.
					yield* ledger.addConflicted(ledger.file().conflicted).pipe(Effect.ignore);
				}
				failMove(move, operationOf(error), printable(scrub(failureText(error))));
				return;
			}
			const result = attempt.success;
			for (const name of result.saved) saved.add(printable(name));
			for (const path of result.unapplied) unapplied.add(printable(path));
			for (const name of result.leftover) leftover.add(printable(name));
			for (const path of result.overwrittenGenerated) overwritten.add(printable(path));
			// A kept entry that no longer applies on the base is resolved in this same run.
			for (const topic of result.notCarried) {
				const index = keep.find((at) => ledger.at(at)?.topic === topic);
				if (index === undefined || queue.some((next) => indexesOf(next).includes(index))) continue;
				if (move.kind === "rebuild" && move.leaving.has(index)) continue;
				// An entry rebuilt from its pushed commit comes back from the change the checkout held before the push.
				const from =
					move.kind === "rebuild" ? Option.getOrUndefined(move.replace.get(index)?.from ?? Option.none()) : undefined;
				queue.push({
					kind: "resolve",
					index,
					paths: [],
					reason: REASONS.notCarried,
					...(from === undefined ? {} : { from }),
				});
			}
		});

	const drain = (queue: Array<Move>) =>
		Effect.gen(function* () {
			while (queue.length > 0) yield* make(queue.shift() as Move, queue);
		});

	/** One entry forgotten: its patch saved, then the entry out of the record. */
	const forgetOne = (index: number) =>
		Effect.gen(function* () {
			const entry = entryAt(index);
			const sources = yield* sourcesOf(index);
			const patch = Option.getOrUndefined(
				yield* saveDropped(job, {
					entry,
					patchPath: dropPatchPathFor(job.gitDir, entry),
					sources: sources.commits,
				}),
			);
			// A write that fails leaves the entry in the record on disk, so it goes back into the ledger too.
			yield* ledger.remove(index).pipe(Effect.tapError(() => ledger.update(index, entry).pipe(Effect.ignore)));
			blocked.delete(index);
			if (patch !== undefined) saved.add(printable(patch.name));
			outcomes.set(index, droppedOutcome(shownTopic(entry, index), sources, patch));
		});

	return {
		forget: (indexes) =>
			Effect.forEach(
				indexes,
				(index) =>
					forgetOne(index).pipe(
						Effect.catch((error) =>
							Effect.sync(() => failed(index, operationOf(error), printable(scrub(failureText(error))))),
						),
					),
				{ discard: true },
			),
		drop: (indexes, orphans = []) =>
			Effect.suspend(() => {
				// One a finish of this run took out already is not saved a second time.
				const left = orphans.filter(({ commit }) => orphaned.get(commit)?._tag !== "Dropped");
				const live = indexes.filter((index) => ledger.at(index) !== undefined);
				if (live.length + left.length === 0) return Effect.void;
				// A failed finish stops every later move, but not a drop: dropping is the way out of a finish that keeps failing.
				stopped = false;
				return drain([{ kind: "drop", indexes: live, orphans: left }]);
			}),
		run: (steps) => drain(movesOf(steps)),
		rebuild: (index, rebuilt) =>
			drain([{ kind: "rebuild", replace: new Map([[index, rebuilt]]), drops: [], leaving: new Set(), orphans: [] }]),
		finish: (drops = [], orphans = []) =>
			Effect.gen(function* () {
				const apart = new Set(orphans.map(({ commit }) => commit));
				const retired = ledger.file().retired.filter((item) => !apart.has(item.commit));
				if (retired.length + orphans.length === 0) return true;
				// Each retired commit's entry: the one of its topic whose change is its pushed commit (no local commit).
				const replace = new Map<number, Rebuilt>();
				for (const item of retired) {
					const index = ledger.live().find((at) => entryAt(at).topic === item.topic && entryAt(at).localCommit === "");
					const pushed = index === undefined ? undefined : Option.getOrUndefined(entryAt(index).pushedCommit);
					if (index === undefined || pushed === undefined || !OBJECT_ID.test(pushed)) return false;
					// A run stopped after its switch left the retired commit behind: the fix is in no working edit then, and the
					// retired commit's change alone would take it back out. One that cannot be told counts as left behind.
					const held = yield* heldBeyondBase(job, item.commit).pipe(Effect.orElseSucceed(() => false));
					const from = Option.some(held ? item.commit : pushed);
					replace.set(index, { as: { ...entryAt(index), localCommit: pushed }, from });
				}
				const now = drops.filter((index) => !replace.has(index));
				const leaving = new Set(drops.filter((index) => replace.has(index)));
				yield* drain([{ kind: "rebuild", replace, drops: now, leaving, orphans }]);
				// An entry the caller drops next has an outcome only when the rebuild failed.
				if ([...leaving].some((index) => outcomes.has(index))) return false;
				const next = new Set([...leaving].map((index) => entryAt(index).topic));
				// An orphan may be a `built` commit, which no retired item stands for: its own outcome says it left.
				return (
					ledger.file().retired.every((item) => next.has(item.topic)) &&
					now.every((index) => outcomes.get(index)?._tag === "Dropped") &&
					orphans.every(({ commit }) => orphaned.get(commit)?._tag === "Dropped")
				);
			}),
		done: () => {
			const sorted = (values: ReadonlySet<string>) => [...values].sort();
			return {
				outcomes,
				orphans: orphaned,
				saved: sorted(saved),
				unapplied: sorted(unapplied),
				// A backup this run kept is news in `saved`, never also a leftover of a later move.
				leftover: sorted(leftover).filter((name) => !saved.has(name)),
				overwrittenGenerated: sorted(overwritten),
			};
		},
	};
};

const NOT_BACK =
	"the working edits an earlier checkout move set aside are not all back yet, so okfit moves nothing more; run settle again, which puts them back first";

/** What a drop that switches nothing records from: no new local commit, nothing conflicted. */
const emptyResult: CheckoutResult = {
	withdrawn: Option.none(),
	dropped: [],
	localCommits: [],
	conflicted: [],
	baselines: [],
	notCarried: [],
	overwrittenGenerated: [],
	onFollowed: false,
	saved: [],
	unapplied: [],
	leftover: [],
};
