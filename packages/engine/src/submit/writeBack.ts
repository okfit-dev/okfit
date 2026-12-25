import { dirname, join } from "node:path";
import { Git } from "@effected/git";
import { Data, Effect, FileSystem, Option } from "effect";
import { isAbsence } from "../config/boundary.js";
import type { Held } from "../settle/checkout.js";
import { holding, markerLines, recordable, sameHeld } from "../settle/checkout.js";
import type { At } from "./blobs.js";
import { treeWith } from "./blobs.js";
import type { ConflictedPath } from "./inflight.js";

/**
 * A file changed between okfit's read and its write: nothing was written.
 *
 * @internal
 */
export class FileMoved extends Data.TaggedError("FileMoved")<{ readonly message: string }> {}

/**
 * A file of the checkout as read for a write: what it holds, and the same as git would record it (its blob in the object
 * store). `undefined`, a path okfit does not write: a directory, a link or a file above it, or one it cannot read.
 *
 * @internal
 */
export const readForWrite = (dir: string, rel: string) =>
	Effect.gen(function* () {
		if (!(yield* plainAbove(dir, rel))) return undefined;
		const held = yield* holding({ dir }, rel);
		const found = yield* recordable({ dir }, rel, held);
		return Option.getOrUndefined(Option.map(found, ({ at }) => ({ held, at })));
	});

/** Whether every directory above `rel` is a real one, or not there: nothing is then written through a link. */
const plainAbove = (dir: string, rel: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		for (let at = dirname(rel); at !== "."; at = dirname(at)) {
			const kind = yield* fs.lstat(join(dir, at)).pipe(
				Effect.map(({ type }) => type === "Directory"),
				Effect.catchIf(isAbsence, () => Effect.succeed(true)),
				Effect.orElseSucceed(() => false),
			);
			if (!kind) return false;
		}
		return true;
	});

/** One file to write: what it holds now, and what it is to hold. */
export interface Write {
	readonly rel: string;
	readonly held: Held;
	readonly to: At;
}

/** How many paths one `git restore` is given. */
const BATCH = 100;

/**
 * Writes files of the checkout as git checks them out (line endings, mode, links), a file with nothing to hold removed.
 * The index stays as it is. Each file is read again first, and when one is not what `held` says nothing is written
 * ({@link FileMoved}); a write by someone else between that read and git's own is not seen.
 *
 * @internal
 */
export const writeFiles = (dir: string, head: string, writes: ReadonlyArray<Write>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const fs = yield* FileSystem.FileSystem;
		if (writes.length === 0) return;
		const tree = yield* treeWith(dir, head, new Map(writes.map(({ rel, to }) => [rel, to])));
		for (const { rel, held } of writes) {
			if (!sameHeld(yield* holding({ dir }, rel), held)) {
				return yield* new FileMoved({ message: "a file changed while okfit read it; run it again" });
			}
		}
		// Removals first: a file may stand where a directory of a written one goes.
		for (const { rel, to } of writes) if (to === undefined) yield* fs.remove(join(dir, rel), { force: true });
		const written = writes.flatMap(({ rel, to }) => (to === undefined ? [] : [`:(top,literal)${rel}`]));
		for (let from = 0; from < written.length; from += BATCH) {
			yield* git.restore(dir, written.slice(from, from + BATCH), { source: tree, worktree: true });
		}
	});

/**
 * How many conflict-marker lines a merged file holds beside the ones a merge just wrote, `before` it held: the baseline
 * the record lists it under, always at least two below what it holds now.
 *
 * @internal
 */
export const listedAs = (dir: string, rel: string, held: Held, merged: At) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const object = merged === undefined ? Option.none() : yield* git.readObject(dir, merged.oid);
		const now = Option.match(object, { onNone: () => 0, onSome: ({ text }) => markerLines(text) });
		const before = held._tag === "File" ? markerLines(new TextDecoder().decode(held.bytes)) : 0;
		return { path: rel, baseline: Math.max(0, Math.min(now - 2, before)) } satisfies ConflictedPath;
	});
