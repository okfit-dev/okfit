import type { WorktreeEntry } from "@effected/git";
import { Git, GitRef } from "@effected/git";
import { Effect, FileSystem, Option } from "effect";
import { carries, isUnamended, topicIn } from "../settle/trust.js";
import { inCheckout } from "./edits.js";
import { isTopic } from "./policy.js";
import { REPLAY_PREFIX } from "./publish.js";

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
 * Whether nothing in the worktree at `path` would be lost with it: git lists no change and no untracked file, or the
 * directory is gone. `false` too when that cannot be read. An ignored file is not listed, so it is not seen.
 */
const holdsNoEdit = (path: string) =>
	Effect.gen(function* () {
		if (!(yield* (yield* FileSystem.FileSystem).exists(path))) return true;
		return (yield* (yield* Git).status(path, { untrackedFiles: "normal" })).length === 0;
	}).pipe(
		inCheckout,
		Effect.orElseSucceed(() => false),
	);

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
 * okfit writes no file of its own into a detached worktree, so a changed or untracked file there is a person's: the
 * worktree stays, and also when its status cannot be read. A commit on its `HEAD` is on no branch, so the worktree stays
 * too unless `spare` answers `true` for that commit: nothing it holds is lost with the worktree. One on a branch goes
 * with its files, so `owned` must pick only branches okfit makes: on any other the files are a person's.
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
	spare: (head: string) => Effect.Effect<boolean, never, Git>,
	branch?: string,
): Effect.Effect<void, never, Git | FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const git = yield* Git;
		for (const tree of yield* git.worktreeList(dir)) {
			if (tree.path === dir || !owned(tree)) continue;
			if (tree.branch === undefined) {
				if (tree.head === undefined || !(yield* spare(tree.head)) || !(yield* holdsNoEdit(tree.path))) continue;
			}
			yield* git.worktreeRemove(dir, tree.path, { force: true }).pipe(Effect.ignore);
		}
		if (branch === undefined) return;
		const ref = `refs/heads/${branch}`;
		if (!(yield* git.refExists(dir, ref))) return;
		// Read again: a worktree that could not be removed still stands on its branch.
		if ((yield* git.worktreeList(dir)).some((tree) => tree.branch === ref)) return;
		yield* git.branchDelete(dir, branch, { force: true });
	}).pipe(inCheckout, Effect.ignore);

/**
 * Whether every commit `head` holds beyond `base` is in `recorded` or reads as okfit's own: it carries an okfit topic
 * trailer and was not amended ({@link isUnamended}). `false` too when that cannot be read.
 *
 * @internal
 */
export const holdsOnlyOkfits = (
	dir: string,
	base: string,
	recorded: ReadonlySet<string>,
	head: string,
): Effect.Effect<boolean, never, Git> =>
	Effect.gen(function* () {
		const git = yield* Git;
		for (const commit of yield* git.revList(dir, `${base}..${head}`)) {
			if (recorded.has(commit)) continue;
			const object = yield* git.readObject(dir, commit);
			if (!Option.exists(object, ({ text }) => topicIn(text) !== "" && isUnamended(text))) return false;
		}
		return true;
	}).pipe(
		inCheckout,
		Effect.orElseSucceed(() => false),
	);

const HEADS = "refs/heads/";

/** A tree a replay makes: at `inTemporaryTree`'s path, and not on another branch, such as settle's own side branch. */
const isReplayTree = (tree: WorktreeEntry): boolean =>
	isTempTree(tree.path, "okfit-submit-") &&
	(tree.branch === undefined || tree.branch.startsWith(HEADS + REPLAY_PREFIX));

/**
 * What `tip` holds beyond `origin/<followed>`: `nothing`, `okfit` for exactly one commit with okfit's trailer for
 * `topic` that does not read as amended ({@link isUnamended}), or `other`, which is also the answer when it cannot be
 * read. `merged` is `nothing` where `tip` itself is such a commit: the followed branch holds okfit's commit by now.
 */
const holds = (dir: string, followed: string, tip: string, topic: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const beyond = yield* git.revList(dir, `refs/remotes/origin/${followed}..${tip}`, { limit: 2 });
		if (beyond.length > 1) return "other" as const;
		const object = yield* git.readObject(dir, tip);
		// The pushed commit has no `Okfit-Branch` trailer, only the local one does, so the topic's is what both carry.
		const made = Option.exists(
			object,
			({ type, text }) => type === "commit" && carries(text, [`Okfit-Topic: ${topic}`]) && isUnamended(text),
		);
		if (beyond.length === 0) return made ? ("merged" as const) : ("nothing" as const);
		return made ? ("okfit" as const) : ("other" as const);
	}).pipe(
		inCheckout,
		Effect.orElseSucceed(() => "other" as const),
	);

/**
 * Whether the branch `ref` still stands where it was created: its reflog holds one entry, git's own for a new branch.
 * A commit, an amend or a reset adds one. `false` too when the reflog is off, expired or cannot be read.
 */
const neverMoved = (dir: string, ref: string) =>
	Effect.gen(function* () {
		const args = ["log", "-g", "-n", "2", "--no-show-signature", "--format=%gs", ref, "--"];
		const { exitCode, stdout } = yield* (yield* Git).raw(dir, args);
		return exitCode === 0 && /^branch: Created from [^\n]*\n?$/.test(stdout);
	}).pipe(
		inCheckout,
		Effect.orElseSucceed(() => false),
	);

/**
 * Removes what a replay that was killed left in the checkout: its registered worktree, then its `okfit-submit/<topic>`
 * branch. Call it only under the checkout's lock, where no other run on that checkout can own them. The lock is per git
 * directory: a run in another linked worktree of the same repository holds its own, and its live replay is not told apart.
 *
 * @remarks
 * A name alone does not make a branch okfit's. It goes when it holds exactly one commit beyond `origin/<followed>`, one
 * okfit made for the topic, or when it holds none and is checked out in okfit's own temporary worktree. A branch with
 * any other commit stays, and so does the worktree on it: someone committed there. A detached worktree goes when its
 * `HEAD` holds nothing beyond `origin/<followed>` and it has no changed or untracked file ({@link clearLeftoverTrees}).
 *
 * okfit leaves the worktree clean once it has committed, so a changed or untracked file beside okfit's own commit is a
 * person's: the branch and its worktree stay then, and also when the worktree's status cannot be read. That holds too
 * once the followed branch has okfit's commit (a merge commit or a fast-forward), so the tip itself is read. A squash
 * merge that keeps the message makes such a tip too, and a later replay of the topic starts on it: the branch's reflog
 * tells that one, which never moved, from a branch okfit committed on. Without a reflog that shows it, or when the
 * replay was killed while it made its local commit out of the pushed one, a worktree that is not clean stays. Before its
 * commit the replay's own files, copies of what the checkout or the record still holds, are not committed either, and a
 * person's edits among them cannot be told apart: they are lost with the worktree. So is a file git ignores.
 *
 * Best effort: what cannot be read or removed is left for the run to refuse (`branch-exists`). So is a branch that holds
 * no commit and has lost its worktree, since nothing shows whose it is. A `followed` that is not a branch name removes
 * nothing.
 *
 * @internal
 */
export const clearReplayLeftovers = (
	dir: string,
	followed: string,
): Effect.Effect<void, never, Git | FileSystem.FileSystem> =>
	Effect.gen(function* () {
		if (!GitRef.isBranchName(followed)) return;
		const git = yield* Git;
		const { trees, branches } = yield* Effect.all({
			trees: git.worktreeList(dir),
			branches: git.forEachRef(dir, { patterns: [HEADS + REPLAY_PREFIX] }),
		}).pipe(inCheckout);
		const replays = trees.filter(isReplayTree);
		for (const { path, branch } of replays) {
			if (branch !== undefined) continue;
			yield* clearLeftoverTrees(
				dir,
				(tree) => tree.path === path && isReplayTree(tree),
				(now) => Effect.map(holds(dir, followed, now, ""), (held) => held === "nothing"),
			);
		}
		for (const { ref, sha } of branches) {
			const topic = ref.slice((HEADS + REPLAY_PREFIX).length);
			if (!isTopic(topic)) continue;
			const found = yield* holds(dir, followed, sha, topic);
			// A replay not yet committed can start on okfit's own commit for the topic, once a squash merge kept its message.
			const held = found === "merged" && (yield* neverMoved(dir, ref)) ? "nothing" : found;
			const standing = replays.filter((tree) => tree.branch === ref);
			if (held === "other" || (held !== "okfit" && standing.length === 0)) continue;
			// Only a replay killed before its commit leaves files of its own there.
			if (held !== "nothing" && !(yield* Effect.forEach(standing, ({ path }) => holdsNoEdit(path))).every(Boolean))
				continue;
			// The branch stays while a worktree stands on it: one that could not be removed, or a person's.
			yield* clearLeftoverTrees(
				dir,
				(tree) => tree.branch === ref && isReplayTree(tree),
				() => Effect.succeed(false),
				ref.slice(HEADS.length),
			);
		}
	}).pipe(Effect.ignore);
