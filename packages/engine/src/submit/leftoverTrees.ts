import type { WorktreeEntry } from "@effected/git";
import { Git } from "@effected/git";
import { Effect } from "effect";
import { inCheckout } from "./edits.js";

/**
 * Whether `path` has the shape of a temporary worktree okfit makes: `<prefix>*` / `tree`.
 *
 * @internal
 */
export const isTempTree = (path: string, prefix: "okfit-submit-" | "okfit-settle-"): boolean => {
	const [parent, name] = path.split(/[\\/]/).slice(-2);
	return name === "tree" && parent !== undefined && parent.startsWith(prefix) && parent.length > prefix.length;
};

/**
 * Removes what a killed run left registered in the checkout: each worktree `owned` picks, then `branch`, when given, if
 * no worktree stands on it. The caller holds the checkout's lock. Never fails: what cannot be removed is left for the
 * step that needs the name, which refuses it.
 *
 * @remarks
 * Under the lock a worktree at one of okfit's temporary paths can only be a leftover, as long as this run has none of
 * its own open: the makers are `withReplayTree`, `withBaseTree`, `withTreeAt` and settle's detached tree (`patchAt`),
 * every caller of them runs under the lock, and `submit --check`, which takes no lock, returns before making one.
 *
 * `branch` is deleted whatever it holds: the caller first makes sure that loses no commit but okfit's own.
 *
 * `dir` itself is never removed, whatever `owned` answers. A worktree the user locked stays, since git refuses it, and
 * so does `branch` while any worktree stands on it. A failed listing removes nothing.
 *
 * @internal
 */
export const clearLeftoverTrees = (
	dir: string,
	owned: (tree: WorktreeEntry) => boolean,
	branch?: string,
): Effect.Effect<void, never, Git> =>
	Effect.gen(function* () {
		const git = yield* Git;
		for (const tree of yield* git.worktreeList(dir)) {
			if (tree.path === dir || !owned(tree)) continue;
			yield* git.worktreeRemove(dir, tree.path, { force: true }).pipe(Effect.ignore);
		}
		if (branch === undefined) return;
		const ref = `refs/heads/${branch}`;
		if (!(yield* git.refExists(dir, ref))) return;
		// Read again: a worktree that could not be removed still stands on its branch.
		if ((yield* git.worktreeList(dir)).some((tree) => tree.branch === ref)) return;
		yield* git.branchDelete(dir, branch, { force: true });
	}).pipe(inCheckout, Effect.ignore);
