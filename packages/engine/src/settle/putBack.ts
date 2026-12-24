import { join } from "node:path";
import { Git } from "@effected/git";
import { Effect, FileSystem, Option } from "effect";
import { MountGitError } from "../mounts/plumbing.js";
import { filesOf, mergeAt, pathsBetween, sameAt } from "../submit/blobs.js";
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
 * Puts back the edits a stopped move set aside, and forgets them: each one the checkout lacks is merged three-way into
 * the file as it is now, so an edit made since stays. No network, no switch.
 *
 * @remarks
 * Where the stopped run left the checkout decides what a file lacks:
 *
 * - The switch was made: a file that does not hold the edit gets it, as the change against the commit it was made on.
 * - The switch failed after git wrote the files and the index, `HEAD` still where it was: the files are taken back to
 *   what they were, the switch's own changes included, or they would read as the user's edits.
 * - It never began: a file is written only where it holds exactly what the switch would have put there, which git does
 *   when it is killed between two files. Every other file is the user's, edited on or not.
 *
 * A file that holds the edit is not written, so a run stopped half way through this one is finished by the next. An
 * edit that clashes is written with conflict markers, listed in the record first; one no file can hold (deleted on one
 * side, a link, binary content, a file that has markers of settle's already) stays in the backup. An untracked file the
 * switch left alone is the user's: edited since, it stays, and so does the backup. Last the index goes back to `HEAD`, the record lets go of the commit, and the ref.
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
		const indexed = new Map((yield* git.lsFiles(dir)).map(({ path, mode, oid }) => [path, { mode, oid }]));
		const half =
			!switched &&
			(between.length === 0 ? carried.switched : between.every((path) => sameAt(indexed.get(path), onto.get(path))));
		const start = switched ? from : onto;
		const listed = new Map(ledger.file().conflicted.map((item) => [item.path, item.baseline]));

		const writes: Array<Write> = [];
		const conflicts: Array<ConflictedPath> = [];
		const unapplied: Array<string> = [];
		const since: Array<string> = [];
		let differs = false;
		for (const rel of pathsBetween(start, edited)) {
			const now = yield* readForWrite(dir, rel);
			const theirs = edited.get(rel);
			if (now !== undefined && sameAt(now.at, theirs)) continue;
			differs = true;
			if (!switched && !half) {
				if (now !== undefined && sameAt(now.at, onto.get(rel))) writes.push({ rel, held: now.held, to: theirs });
				else since.push(rel);
				continue;
			}
			if (now === undefined) {
				unapplied.push(rel);
				continue;
			}
			// A file neither commit has is one the switch leaves where it is: what is there now is the user's.
			if (start.get(rel) === undefined && onto.get(rel) === undefined && now.at !== undefined) {
				unapplied.push(rel);
				continue;
			}
			if (listed.has(rel) && markersOf(now.held) > (listed.get(rel) ?? 0)) {
				unapplied.push(rel);
				continue;
			}
			const merged = yield* mergeAt(dir, { base: start.get(rel), ours: now.at, theirs });
			if (merged.how === "ours") continue;
			if (merged.how === "clash") {
				unapplied.push(rel);
				continue;
			}
			if (merged.how === "conflict") conflicts.push(yield* listedAs(dir, rel, now.held, merged.at));
			writes.push({ rel, held: now.held, to: merged.at });
		}
		// Git was killed between two files when one of them is as the switch writes it. A file edited since may then have
		// been edited without the edit set aside; where it does not hold it, the backup is all that says so.
		if (since.length > 0 && !switched && !half) {
			const written = Effect.fnUntraced(function* (rel: string) {
				const now = yield* readForWrite(dir, rel);
				return now !== undefined && sameAt(now.at, onto.get(rel));
			});
			if (writes.length > 0 || (yield* Effect.filter(between, written)).length > 0) {
				for (const rel of since) {
					const now = yield* readForWrite(dir, rel);
					const versions = { base: from.get(rel), ours: now?.at, theirs: edited.get(rel) };
					if (now === undefined || (yield* mergeAt(dir, versions)).how !== "ours") unapplied.push(rel);
				}
			}
		}

		// The backup of the same move, and one more for each edit that is whole in no file and that it does not hold.
		const backups = yield* stoppedFor(job, aside.onto, edited);
		const unsaved = [...unapplied, ...conflicts.map(({ path }) => path)].filter(
			(rel) => !backups.some(({ paths }) => paths.has(rel)),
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
		if (switched || half) yield* git.reset(dir, { mode: "mixed", ref: head });

		// The backup is gone when every edit is in its file as it was, else kept and named.
		const whole =
			switched || half
				? unapplied.length === 0 && writes.every(({ rel, to }) => sameAt(to, edited.get(rel)))
				: !differs;
		// Where no switch began the edits never left the checkout, so there is no backup to name.
		const stayed = !switched && !half && unapplied.length === 0;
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
