import { Effect } from "effect";
import type {
	CarriedEdits,
	ConflictedPath,
	InFlightEntry,
	InFlightFile,
	InFlightRecordError,
	RetiredCommit,
} from "../submit/inflight.js";
import { InFlightRecord } from "../submit/inflight.js";

/**
 * The in-flight record of one checkout as a settle run changes it: entries stay at the index they were read at (a
 * removed one leaves its slot empty), and every change is written through `InFlightRecord.write` at once, unless the
 * run only reads (`check`), when it stays in memory.
 *
 * @internal
 */
export interface Ledger {
	/** The entry at `index` now, `undefined` once removed. */
	readonly at: (index: number) => InFlightEntry | undefined;
	/** The indexes still holding an entry, in record order. */
	readonly live: () => ReadonlyArray<number>;
	readonly file: () => InFlightFile;
	readonly update: (index: number, entry: InFlightEntry) => Effect.Effect<void, InFlightRecordError>;
	/** Several updates as one write. */
	readonly updateAll: (
		changes: ReadonlyArray<readonly [index: number, entry: InFlightEntry]>,
	) => Effect.Effect<void, InFlightRecordError>;
	readonly remove: (index: number) => Effect.Effect<void, InFlightRecordError>;
	/**
	 * Adds paths to the record's top-level `conflicted` list (a union, sorted by path); a path already listed keeps the
	 * lower of its two baselines. After a {@link Ledger.listConflicts} the union is with the list as it was before that
	 * call, so what it listed and `paths` does not name leaves again.
	 */
	readonly addConflicted: (paths: ReadonlyArray<ConflictedPath>) => Effect.Effect<void, InFlightRecordError>;
	/**
	 * Adds the paths a move is about to apply again to `conflicted`, before its switch; the next
	 * {@link Ledger.addConflicted} narrows the list to what it was before, plus the real conflicts. Writes on a change.
	 */
	readonly listConflicts: (paths: ReadonlyArray<ConflictedPath>) => Effect.Effect<void, InFlightRecordError>;
	/** Takes paths off `conflicted`: they hold no conflict. Writes on a change. */
	readonly dropConflicted: (paths: ReadonlySet<string>) => Effect.Effect<void, InFlightRecordError>;
	/** Removes the retired items naming `commits` (a finished move no longer needs them); writes on a change. */
	readonly dropRetired: (commits: ReadonlyArray<string>) => Effect.Effect<void, InFlightRecordError>;
	/**
	 * Removes the retired items (matched by topic and commit) and `built` ids the checkout no longer holds, as one
	 * write, only on a change.
	 */
	readonly prune: (gone: {
		readonly retired: ReadonlyArray<RetiredCommit>;
		readonly built: ReadonlyArray<string>;
	}) => Effect.Effect<void, InFlightRecordError>;
	/** Adds commits a rebuild made to the record's `built` list, before its switch; writes on a change. */
	readonly addBuilt: (commits: ReadonlyArray<string>) => Effect.Effect<void, InFlightRecordError>;
	/** Removes `commits` from `built` (a move that stopped before its switch); writes on a change. */
	readonly removeBuilt: (commits: ReadonlyArray<string>) => Effect.Effect<void, InFlightRecordError>;
	/** Empties `built` once a move's switch and record write are done; writes on a change. */
	readonly clearBuilt: () => Effect.Effect<void, InFlightRecordError>;
	/** Names the edits a move set aside, before its switch, or none once they are back; writes on a change. */
	readonly setCarried: (carried: CarriedEdits | undefined) => Effect.Effect<void, InFlightRecordError>;
}

/** `list` and `paths` as one list sorted by path; a path in both keeps the lower of its baselines. */
const union = (
	list: ReadonlyArray<ConflictedPath>,
	paths: ReadonlyArray<ConflictedPath>,
): ReadonlyArray<ConflictedPath> => {
	const merged = new Map(list.map((item) => [item.path, item.baseline]));
	for (const { path, baseline } of paths) merged.set(path, Math.min(merged.get(path) ?? baseline, baseline));
	return [...merged]
		.map(([path, baseline]) => ({ path, baseline }))
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};

/** A ledger over `initial`, the record read from `gitDir`; `write: false` keeps every change in memory. */
export const makeLedger = (gitDir: string, initial: InFlightFile, write: boolean) =>
	Effect.gen(function* () {
		const record = yield* InFlightRecord;
		const slots: Array<InFlightEntry | undefined> = [...initial.entries];
		let conflicted: ReadonlyArray<ConflictedPath> = initial.conflicted;
		/** `conflicted` as it was before a `listConflicts` no `addConflicted` has followed yet. */
		let unlisted: ReadonlyArray<ConflictedPath> | undefined;
		let retired: ReadonlyArray<RetiredCommit> = initial.retired;
		let built: ReadonlyArray<string> = initial.built;
		let carried: CarriedEdits | undefined = initial.carried;
		const file = (): InFlightFile => ({
			entries: slots.filter((entry): entry is InFlightEntry => entry !== undefined),
			conflicted,
			retired,
			built,
			...(carried === undefined ? {} : { carried }),
		});
		const persist = write ? Effect.suspend(() => record.write(gitDir, file())) : Effect.void;
		const setConflicted = (next: ReadonlyArray<ConflictedPath>) => {
			const same =
				next.length === conflicted.length &&
				next.every((item, at) => item.path === conflicted[at]?.path && item.baseline === conflicted[at]?.baseline);
			if (same) return Effect.void;
			conflicted = next;
			return persist;
		};
		const ledger: Ledger = {
			at: (index) => slots[index],
			live: () => slots.flatMap((entry, index) => (entry === undefined ? [] : [index])),
			file,
			update: (index, entry) =>
				Effect.suspend(() => {
					slots[index] = entry;
					return persist;
				}),
			updateAll: (changes) =>
				Effect.suspend(() => {
					if (changes.length === 0) return Effect.void;
					for (const [index, entry] of changes) slots[index] = entry;
					return persist;
				}),
			remove: (index) =>
				Effect.suspend(() => {
					slots[index] = undefined;
					return persist;
				}),
			addConflicted: (paths) =>
				Effect.suspend(() => {
					const from = unlisted ?? conflicted;
					unlisted = undefined;
					return setConflicted(union(from, paths));
				}),
			listConflicts: (paths) =>
				Effect.suspend(() => {
					unlisted = conflicted;
					return setConflicted(union(conflicted, paths));
				}),
			dropConflicted: (paths) => Effect.suspend(() => setConflicted(conflicted.filter(({ path }) => !paths.has(path)))),
			dropRetired: (commits) =>
				Effect.suspend(() => {
					const kept = retired.filter((item) => !commits.includes(item.commit));
					if (kept.length === retired.length) return Effect.void;
					retired = kept;
					return persist;
				}),
			prune: (gone) =>
				Effect.suspend(() => {
					const keptRetired = retired.filter(
						(item) => !gone.retired.some((each) => each.topic === item.topic && each.commit === item.commit),
					);
					const keptBuilt = built.filter((commit) => !gone.built.includes(commit));
					if (keptRetired.length === retired.length && keptBuilt.length === built.length) return Effect.void;
					retired = keptRetired;
					built = keptBuilt;
					return persist;
				}),
			addBuilt: (commits) =>
				Effect.suspend(() => {
					const added = commits.filter((commit) => !built.includes(commit));
					if (added.length === 0) return Effect.void;
					built = [...built, ...added];
					return persist;
				}),
			removeBuilt: (commits) =>
				Effect.suspend(() => {
					const kept = built.filter((commit) => !commits.includes(commit));
					if (kept.length === built.length) return Effect.void;
					built = kept;
					return persist;
				}),
			clearBuilt: () =>
				Effect.suspend(() => {
					if (built.length === 0) return Effect.void;
					built = [];
					return persist;
				}),
			setCarried: (next) =>
				Effect.suspend(() => {
					if (next?.commit === carried?.commit && next?.switched === carried?.switched) return Effect.void;
					carried = next;
					return persist;
				}),
		};
		return ledger;
	});
