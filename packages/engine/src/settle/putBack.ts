import { join } from "node:path";
import type { LsFilesEntry } from "@effected/git";
import { Git } from "@effected/git";
import { Effect, FileSystem, Option } from "effect";
import { MountGitError } from "../mounts/plumbing.js";
import type { At } from "../submit/blobs.js";
import { filesOf, mergeAt, pathsBetween, plumb, sameAt } from "../submit/blobs.js";
import { failWith, inCheckout, printable } from "../submit/edits.js";
import type { CarriedEdits, ConflictedPath, InFlightRecordError } from "../submit/inflight.js";
import type { Write } from "../submit/writeBack.js";
import { listedAs, readForWrite, writeFiles } from "../submit/writeBack.js";
import type { SetAside } from "./carried.js";
import { readSetAside, unpin } from "./carried.js";
import { pathsPatch } from "./change.js";
import type { Held } from "./checkout.js";
import { finishBackups, markerLines, saveStopped, stoppedFor } from "./checkout.js";
import type { Ledger } from "./ledger.js";
import type { TrustJob } from "./trust.js";

/**
 * What the edits a stopped move had set aside came to, every path printable.
 *
 * @internal
 */
export interface PutBack {
	/** The files written: an edit the checkout lacked is in them again. */
	readonly putBack: ReadonlyArray<string>;
	/** The ones of them that now hold conflict markers. */
	readonly conflicted: ReadonlyArray<string>;
	/** The files whose edit could not be put back; `saved` holds it. */
	readonly unapplied: ReadonlyArray<string>;
	/** The backups kept, relative to the git directory. */
	readonly saved: ReadonlyArray<string>;
}

/** The conflict-marker lines a path holds; for a link the ones in its target text, where git writes those of a conflict. */
const markersOf = (held: Held): number => {
	if (held._tag === "Link") return markerLines(held.target);
	return held._tag === "File" ? markerLines(new TextDecoder().decode(held.bytes)) : 0;
};

const NOTHING: PutBack = { putBack: [], conflicted: [], unapplied: [], saved: [] };

/** Whether `head` holds `commit`. */
const holdsCommit = (dir: string, commit: string, head: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		return Option.contains(yield* git.mergeBaseOption(dir, commit, head), commit);
	});

/** Whether the switch from `aside.head` to `aside.onto` was made, from where `HEAD` stands now. */
const wasSwitched = (dir: string, aside: SetAside, head: string, recorded: boolean) =>
	Effect.gen(function* () {
		if (aside.onto === aside.head) return recorded;
		if (head === aside.onto) return true;
		if (head === aside.head) return false;
		// The user committed on top since, or went elsewhere: the later of the two commits `HEAD` holds is where it stood.
		const onto = yield* holdsCommit(dir, aside.onto, head);
		const from = yield* holdsCommit(dir, aside.head, head);
		if (onto && from) return yield* holdsCommit(dir, aside.head, aside.onto);
		return onto || !from;
	});

/**
 * Takes out of the index what a stopped re-apply staged, so that it reads as `head` again. A path that holds anything
 * else was staged by the user since, and stays as they staged it.
 */
const unstage = (
	dir: string,
	head: string,
	entries: ReadonlyArray<LsFilesEntry>,
	aside: {
		readonly from: ReadonlyMap<string, At>;
		readonly edited: ReadonlyMap<string, At>;
		readonly onto: ReadonlyMap<string, At>;
		/** Whether the switch itself wrote the index, and `HEAD` never followed. */
		readonly half: boolean;
	},
) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const committed = yield* filesOf(dir, head);
		const unmerged = new Set(entries.flatMap(({ path, stage }) => (stage === 0 ? [] : [path])));
		const index = new Map(entries.map(({ path, mode, oid }): [string, At] => [path, { mode, oid }]));
		const ours: Array<string> = [];
		let users = 0;
		for (const path of new Set([...unmerged, ...pathsBetween(committed, index)])) {
			const at = index.get(path);
			const [base, edit, onto] = [aside.from.get(path), aside.edited.get(path), aside.onto.get(path)];
			const applied = Effect.gen(function* () {
				if (sameAt(base, edit)) return false;
				return sameAt(at, edit) || sameAt(at, (yield* mergeAt(dir, { base, ours: onto, theirs: edit })).at);
			});
			const written = aside.half && sameAt(at, onto);
			if (unmerged.has(path) || written || (yield* applied)) ours.push(path);
			else users++;
		}
		if (users === 0) return yield* git.reset(dir, { mode: "mixed", ref: head });
		const none = "0".repeat(head.length);
		const lines = ours.flatMap((path) => {
			const at = committed.get(path);
			return [`0 ${none}\t${path}\0`, ...(at === undefined ? [] : [`${at.mode} ${at.oid}\t${path}\0`])];
		});
		if (lines.length > 0) yield* plumb(dir, ["update-index", "-z", "--index-info"], lines.join(""));
	});

/**
 * Puts back the edits a stopped move set aside, and forgets them: each one the checkout lacks is merged three-way into
 * the file as it is now, so an edit made since stays. No network, no switch.
 *
 * @remarks
 * What each file holds decides, never only where `HEAD` is: the user can have gone back to the old commit since. A file
 * that has the edit, whole or among later ones, is not written, so a run stopped half way through this one is finished
 * by the next. One that lacks it gets it. An edit the user took out on purpose after the stop therefore comes back.
 *
 * - An edit that clashes is written with conflict markers, listed in the record first, but only where the switch is
 *   known to have been made. Elsewhere the user may have typed over it, so the file stays and the backup is named.
 * - One no file can hold (deleted on one side, a link, binary content, a file that has markers of settle's already, a
 *   path outside a sparse checkout) stays in the backup. An untracked file the switch left alone is the user's: edited
 *   since, it stays, and so does the backup.
 * - While `HEAD` is not at the new commit, a file that holds exactly what the switch writes goes back to what it was,
 *   or the switch's own change would read as the user's. When git had also written the whole index, so does a file
 *   edited since.
 *
 * Last the index goes back to `HEAD`, but for a path the user staged since, the record lets go of the commit, and the
 * ref.
 *
 * The commit is let go only once every edit no file has whole is in a backup that is named: where the move's own is gone,
 * or no longer holds the edit, a new one is written from the commit before any file is. When that fails nothing is
 * written and nothing let go. Its name and first line are those of the move's own, so a run stopped after it leaves it
 * for the next one to find and name.
 *
 * A commit that cannot be read, or that is not the one the ref names, is let go too: the backup still says its move
 * stopped, so the same report names it. `keepUnreadable` leaves it recorded instead, for a run that names no backup.
 *
 * @internal
 */
export const putBackCarried = (
	job: TrustJob & { readonly gitDir: string },
	ledger: Ledger,
	carried: CarriedEdits,
	options: { readonly keepUnreadable: boolean },
) =>
	Effect.gen(function* () {
		const { dir, gitDir } = job;
		const git = yield* Git;
		const fs = yield* FileSystem.FileSystem;
		const forget = ledger.setCarried(undefined).pipe(Effect.andThen(unpin(dir)));
		const read = yield* readSetAside(dir, carried.commit);
		const trees = Option.isNone(read)
			? Option.none()
			: yield* Effect.all([
					filesOf(dir, read.value.commit),
					filesOf(dir, read.value.head),
					filesOf(dir, read.value.onto),
				]).pipe(Effect.option);
		if (Option.isNone(read) || Option.isNone(trees)) {
			if (options.keepUnreadable) {
				return yield* new MountGitError({ checkout: job.checkout.path, operation: "put-back", message: UNREADABLE });
			}
			yield* forget;
			return NOTHING;
		}
		const aside = read.value;
		const head = yield* git.revParse(dir, "HEAD");
		const [edited, from, onto] = trees.value;
		const switched = yield* wasSwitched(dir, aside, head, carried.switched);
		const between = pathsBetween(from, onto);
		const entries = yield* git.lsFiles(dir);
		const indexed = new Map(entries.map(({ path, mode, oid }) => [path, { mode, oid }]));
		// Outside a sparse checkout: the file is not there because git was told to leave it out, not because it is gone.
		const leftOut = new Set(entries.flatMap(({ path, skipWorktree }) => (skipWorktree ? [path] : [])));
		const half =
			!switched &&
			(between.length === 0 ? carried.switched : between.every((path) => sameAt(indexed.get(path), onto.get(path))));
		const listed = new Map(ledger.file().conflicted.map((item) => [item.path, item.baseline]));

		const writes: Array<Write> = [];
		const conflicts: Array<ConflictedPath> = [];
		const unapplied: Array<string> = [];
		/** The edits that are not in their file exactly as they were set aside, `writes` made. */
		const differing = new Set<string>();
		const edits = pathsBetween(from, edited);
		for (const rel of switched ? edits : new Set([...edits, ...between])) {
			const now = yield* readForWrite(dir, rel);
			const theirs = edited.get(rel);
			const isEdit = !sameAt(theirs, from.get(rel));
			if (now !== undefined && sameAt(now.at, theirs)) continue;
			if (leftOut.has(rel) && !isEdit) continue;
			// `HEAD` is not at the new commit, so what the switch wrote goes back to what was there, the user's edit or not.
			const written = !switched && now !== undefined && sameAt(now.at, onto.get(rel));
			if (written && !leftOut.has(rel)) {
				writes.push({ rel, held: now.held, to: theirs });
				continue;
			}
			if (!isEdit && !half) continue;
			if (isEdit) differing.add(rel);
			if (now === undefined || leftOut.has(rel)) {
				unapplied.push(rel);
				continue;
			}
			const merged = yield* mergeAt(dir, { base: half ? onto.get(rel) : from.get(rel), ours: now.at, theirs });
			if (merged.how === "ours") continue;
			// Three that stay as they are, the edit in the backup: a file neither commit has, which the switch leaves where it
			// is, so what is there now is the user's; one that has markers of settle's already; and one no file can be made of.
			const own = from.get(rel) === undefined && onto.get(rel) === undefined && now.at !== undefined;
			const marked = listed.has(rel) && markersOf(now.held) > (listed.get(rel) ?? 0);
			// Markers are written only where the switch is known to have taken the edit out: elsewhere the user may have
			// typed over it, or taken it back.
			if (own || marked || merged.how === "clash" || (merged.how === "conflict" && !switched && !half)) {
				unapplied.push(rel);
				continue;
			}
			if (merged.how === "conflict") conflicts.push(yield* listedAs(dir, rel, now.held, merged.at));
			writes.push({ rel, held: now.held, to: merged.at });
			if (sameAt(merged.at, theirs)) differing.delete(rel);
		}

		// The backup of the same move, and one more for each edit that is whole in no file and that it does not hold.
		const backups = yield* stoppedFor(job, aside.onto, edited);
		const unsaved = [...unapplied, ...conflicts.map(({ path }) => path)].filter(
			(rel) => differing.has(rel) && !backups.some(({ paths }) => paths.has(rel)),
		);
		const names = backups.map(({ name }) => name);
		if (unsaved.length > 0) {
			const patch = yield* pathsPatch(job, aside.commit, unsaved);
			const edits = new Map(unsaved.map((rel) => [rel, edited.get(rel)]));
			names.push(yield* saveStopped(job, aside.onto, edits, patch));
		}
		if (conflicts.length > 0) yield* ledger.addConflicted(conflicts);
		yield* writeFiles(dir, head, writes);
		// The stopped move listed every file it was about to write; the ones with no conflict in them leave again.
		const clear = new Set<string>();
		for (const { path, baseline } of ledger.file().conflicted) {
			const now = yield* readForWrite(dir, path);
			if (now === undefined || now.held._tag === "Other") continue;
			if (markersOf(now.held) <= baseline) clear.add(path);
		}
		yield* ledger.dropConflicted(clear);
		// A stopped re-apply leaves its files staged, or unmerged; before a switch the index is the user's.
		if (switched || half) yield* unstage(dir, head, entries, { from, edited, onto, half });

		// The backup is gone when every edit is in its file as it was, else kept and named: unless no edit had to be written
		// and the switch is not known to have been made, where the user edited on from what was set aside.
		const whole = differing.size === 0;
		const stayed = !whole && !switched && !half && unapplied.length === 0 && writes.length === 0;
		yield* forget;
		if (whole) for (const name of names) yield* fs.remove(join(gitDir, name)).pipe(Effect.ignore);
		else if (stayed) yield* finishBackups(gitDir, names);
		return {
			putBack: writes.flatMap(({ rel }) => (sameAt(edited.get(rel), from.get(rel)) ? [] : [printable(rel)])),
			conflicted: conflicts.map(({ path }) => printable(path)),
			unapplied: unapplied.map(printable),
			saved: whole || stayed ? [] : names.map(printable),
		} satisfies PutBack;
	}).pipe(
		inCheckout,
		Effect.mapError((error): MountGitError | InFlightRecordError =>
			error._tag === "MountGitError" || error._tag === "InFlightRecordError"
				? error
				: failWith(job.checkout, job.dir, "", "put-back")(error),
		),
	);

const UNREADABLE = "git no longer has the working edits okfit set aside when an earlier move stopped";
