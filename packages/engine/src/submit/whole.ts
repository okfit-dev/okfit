import { Git } from "@effected/git";
import { Effect, Option } from "effect";
import type { At, Merged } from "./blobs.js";
import { PlumbingError, filesOf, mergeAt, pathsBetween, sameAt } from "./blobs.js";

/**
 * One file whose change a pull request holds and `ours` lacks.
 *
 * @internal
 */
export interface MissingChange {
	readonly path: string;
	/** What the pushed commit holds there. */
	readonly pushed: At;
	/** What the change put onto `ours` came to: `theirs` or `merged`, and for a file kept as the base has it a clash. */
	readonly merged: Merged;
}

/**
 * The files whose change by the commit `pushed` is not in `ours`, by path: a file is one when putting the change onto it
 * changes it. So the two are compared as changes, never as files: a base that moved, or an edit elsewhere in the file,
 * is no difference. A rename is a deletion and a new file, each compared on its own.
 *
 * @remarks
 * Where the change clashes with what `ours` holds, someone edited those lines, which is a resolution or a fix and counts
 * as holding it. Unless the file is exactly what `base`, the commit `ours` was made from, has: nobody edited it since, so
 * the change is gone from it, or the base's version was kept on purpose, and only the user can say which. `skip` names
 * the files left out (the generated ones, made anew for each push).
 *
 * @internal
 */
export const missingFrom = (
	dir: string,
	pushed: string,
	ours: (path: string) => At,
	base: ReadonlyMap<string, At>,
	skip: (path: string) => boolean,
) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const object = yield* git
			.readObject(dir, pushed)
			.pipe(Effect.catchTag("ObjectHashMismatchError", () => Effect.succeedNone));
		const parent = Option.match(object, {
			onNone: () => undefined,
			onSome: ({ text }) => /^parent ([0-9a-f]+)$/m.exec(text.split("\n\n", 1)[0] ?? "")?.[1],
		});
		if (parent === undefined) {
			return yield* new PlumbingError({ message: "the commit okfit pushed cannot be read" });
		}
		const [before, after] = [yield* filesOf(dir, parent), yield* filesOf(dir, pushed)];
		const missing: Array<MissingChange> = [];
		for (const path of pathsBetween(before, after)) {
			if (skip(path)) continue;
			const now = ours(path);
			const theirs = after.get(path);
			const merged = yield* mergeAt(dir, { base: before.get(path), ours: now, theirs });
			const clashes = merged.how === "conflict" || merged.how === "clash";
			if (merged.how === "ours" || (clashes && !sameAt(now, base.get(path)))) continue;
			missing.push({ path, pushed: theirs, merged });
		}
		return missing;
	});
