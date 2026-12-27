import { Git } from "@effected/git";
import { Effect, Option } from "effect";
import type { At } from "../submit/blobs.js";
import { filesOf, sameAt } from "../submit/blobs.js";
import { bundleRootsOf, failWith, inCheckout, isGenerated, printable } from "../submit/edits.js";
import type { ConflictedPath } from "../submit/inflight.js";
import { shownPr, shownTopic } from "../submit/inflight.js";
import { missingFrom } from "../submit/whole.js";
import type { Write } from "../submit/writeBack.js";
import { listedAs, readForWrite, writeFiles } from "../submit/writeBack.js";
import { dropTracking, fetchTip, requirePushed, validateEntry } from "./change.js";
import { saveEdits } from "./checkout.js";
import type { SettleRun } from "./entry.js";
import type { SettleOutcome } from "./outcome.js";
import { REASONS } from "./outcome.js";

/** What a restore came to, and the backup it left of the working edits in the files it wrote. */
export interface RestoreResult {
	readonly outcome: SettleOutcome;
	readonly saved: ReadonlyArray<string>;
	/** The files whose missing change no file could be written for. */
	readonly unapplied: ReadonlyArray<string>;
}

/**
 * Puts back into the working files what the pull request of a marked entry changes and they lack: exactly the files an
 * update would refuse to push without (`missingFrom`), measured against what the checkout holds now. Moves nothing.
 *
 * @remarks
 * Each change is merged into the file as it is, so no edit is overwritten, and the working edits in the files written
 * are saved as a patch first, which stays. Where the followed branch changed the same lines the file gets conflict
 * markers, listed in the record before it is written; where no such file can be written (one side deletes it, a link,
 * binary content) it gets the pull request's version whole: it held no edit then. A path under a link or a file, or that
 * is a directory, is `unapplied`.
 *
 * Only for an entry settle marked whose change is working edits: any other keeps its change as a commit, and nothing of
 * it can be missing. The pushed commit is fetched when the checkout no longer has it.
 *
 * @internal
 */
export const restoreEntry = (run: SettleRun, index: number) =>
	Effect.gen(function* () {
		const { job, ledger } = run;
		const { dir } = job;
		const git = yield* Git;
		const entry = ledger.at(index);
		const refused = (topic: string, message: string): RestoreResult => ({
			outcome: { _tag: "Failed", topic, operation: "restore", message },
			saved: [],
			unapplied: [],
		});
		if (entry === undefined) return refused("", REASONS.restoreMiss);
		const topic = shownTopic(entry, index);
		const { pushed } = yield* validateEntry(job, entry);
		if (entry.state !== "needs-resolution" || entry.localCommit !== "" || Option.isNone(pushed)) {
			return refused(topic, REASONS.restoreNothing);
		}
		const writable = bundleRootsOf(job.checkout, job.set, { writable: true });
		const known = yield* git.objectInfo(dir, pushed.value).pipe(inCheckout);
		if (Option.isNone(known)) yield* fetchTip(job, dir, entry.branch);

		return yield* Effect.gen(function* () {
			yield* requirePushed(job, entry.topic, pushed.value);
			const head = yield* git.revParse(dir, "HEAD");
			const base = yield* filesOf(dir, head);
			const parent = yield* git.revParse(dir, `${pushed.value}^1`);
			const [before, after] = [yield* filesOf(dir, parent), yield* filesOf(dir, pushed.value)];
			const now = new Map<string, NonNullable<Effect.Success<ReturnType<typeof readForWrite>>>>();
			const unapplied: Array<string> = [];
			for (const rel of new Set([...before.keys(), ...after.keys()])) {
				if (sameAt(before.get(rel), after.get(rel)) || isGenerated(rel, writable)) continue;
				const read = yield* readForWrite(dir, rel);
				if (read === undefined) unapplied.push(rel);
				else now.set(rel, read);
			}
			const missing = yield* missingFrom(
				dir,
				pushed.value,
				(rel) => now.get(rel)?.at,
				base,
				(rel) => !now.has(rel),
				entry.replaced,
			);
			const writes: Array<Write> = [];
			const conflicts: Array<ConflictedPath> = [];
			for (const { path: rel, pushed: whole, merged } of missing) {
				const held = now.get(rel)?.held;
				if (held === undefined) continue;
				const to: At = merged.how === "clash" ? whole : merged.at;
				if (merged.how === "conflict") conflicts.push(yield* listedAs(dir, rel, held, merged.at));
				writes.push({ rel, held, to });
			}
			const edited = writes.map(({ rel }) => rel).filter((rel) => !sameAt(now.get(rel)?.at, base.get(rel)));
			const saved = yield* saveEdits(job, head, entry.topic, edited);
			if (conflicts.length > 0) yield* ledger.addConflicted(conflicts);
			yield* writeFiles(dir, head, writes);
			return {
				outcome: {
					_tag: "Restored",
					topic,
					pr: shownPr(entry),
					paths: writes.map(({ rel }) => printable(rel)),
					conflicted: conflicts.map(({ path }) => printable(path)),
				},
				saved,
				unapplied: unapplied.map(printable),
			} satisfies RestoreResult;
		}).pipe(
			inCheckout,
			Effect.mapError((error) =>
				error._tag === "InFlightRecordError" || error._tag === "MountGitError"
					? error
					: failWith(job.checkout, dir, "", "restore")(error),
			),
			Effect.ensuring(Option.isNone(known) ? dropTracking(job, entry.branch) : Effect.void),
		);
	});
