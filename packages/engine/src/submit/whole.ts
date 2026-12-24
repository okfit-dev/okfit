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

/** Every file of a commit's parent and of the commit. */
interface Change {
	readonly before: ReadonlyMap<string, At>;
	readonly after: ReadonlyMap<string, At>;
}

/** What `commit` changed; none for one git cannot read, or with no parent. */
const changeOf = (dir: string, commit: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const object = yield* git
			.readObject(dir, commit)
			.pipe(Effect.catchTag("ObjectHashMismatchError", () => Effect.succeedNone));
		const parent = Option.match(object, {
			onNone: () => undefined,
			onSome: ({ text }) => /^parent ([0-9a-f]+)$/m.exec(text.split("\n\n", 1)[0] ?? "")?.[1],
		});
		if (parent === undefined) return Option.none<Change>();
		return Option.some<Change>({ before: yield* filesOf(dir, parent), after: yield* filesOf(dir, commit) });
	});

/**
 * The files whose change by the commit `pushed` is not in `ours`, by path: a file is one when putting the change onto it
 * changes it. So the two are compared as changes, never as files: a base that moved, or an edit elsewhere in the file,
 * is no difference. A rename is a deletion and a new file, each compared on its own.
 *
 * @remarks
 * Where the change clashes with what `ours` holds, someone edited those lines, which is a resolution or a fix and counts
 * as holding it. Unless the file is exactly what `base`, the commit `ours` was made from, has: nobody edited it since, so
 * the change is gone from it, or the base's version was kept on purpose, and only the user can say which. The same goes
 * for a file that is exactly as one of `replaced`, the earlier commits of the pull request, had it: an update since
 * changed those lines, and no one has typed there after it. `skip` names the files left out (the generated ones, made
 * anew for each push).
 *
 * @internal
 */
export const missingFrom = (
	dir: string,
	pushed: string,
	ours: (path: string) => At,
	base: ReadonlyMap<string, At>,
	skip: (path: string) => boolean,
	replaced: ReadonlyArray<string> = [],
) =>
	Effect.gen(function* () {
		const change = yield* changeOf(dir, pushed);
		if (Option.isNone(change)) {
			return yield* new PlumbingError({ message: "the commit okfit pushed cannot be read" });
		}
		const { before, after } = change.value;
		// Read only when a file clashes; one git has pruned since says nothing.
		const earlier = yield* Effect.cached(
			Effect.forEach(replaced, (commit) =>
				changeOf(dir, commit).pipe(Effect.orElseSucceed(() => Option.none<Change>())),
			),
		);
		/** Whether `now` is what an earlier commit of the pull request has there, or what its change makes of `base`. */
		const isEarlier = (path: string, now: At) =>
			Effect.gen(function* () {
				for (const old of yield* earlier) {
					if (Option.isNone(old)) continue;
					const [from, to] = [old.value.before.get(path), old.value.after.get(path)];
					if (sameAt(from, to)) continue;
					if (sameAt(now, to)) return true;
					const put = yield* mergeAt(dir, { base: from, ours: base.get(path), theirs: to });
					if (sameAt(now, put.at)) return true;
				}
				return false;
			});
		const missing: Array<MissingChange> = [];
		for (const path of pathsBetween(before, after)) {
			if (skip(path)) continue;
			const now = ours(path);
			const theirs = after.get(path);
			const merged = yield* mergeAt(dir, { base: before.get(path), ours: now, theirs });
			const clashes = merged.how === "conflict" || merged.how === "clash";
			if (merged.how === "ours") continue;
			if (!clashes || sameAt(now, base.get(path))) {
				missing.push({ path, pushed: theirs, merged });
				continue;
			}
			if (!(yield* isEarlier(path, now))) continue;
			// Nobody typed what the file holds, so it is replaced by the change as pushed, wherever that fits the base.
			const whole = yield* mergeAt(dir, { base: before.get(path), ours: base.get(path), theirs });
			missing.push({
				path,
				pushed: theirs,
				merged: whole.how === "conflict" || whole.how === "clash" ? merged : whole,
			});
		}
		return missing;
	});
