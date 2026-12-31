import { join, relative, sep } from "node:path";
import { Git, GitRef } from "@effected/git";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { heldFiles } from "../config/access.js";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import { escapesRoot } from "../confinement.js";
import { scrubbedFailureText } from "../failureText.js";
import { CONTROL, MountGitError, escapePattern, refusedConfigKeys } from "../mounts/plumbing.js";
import { REPOSITORY_VARIABLES, refusedRepositoryKeys } from "../provenance/RepositoryGit.js";

/**
 * What a writable checkout's working tree holds beyond `HEAD`, once the generated files are set aside.
 *
 * @public
 */
export interface CheckoutEdits {
	/** The commit the edits are measured against: the checkout's `HEAD`. */
	readonly head: string;
	/**
	 * The paths a submit carries: changed tracked paths and untracked, non-ignored files under a bundle root the
	 * consumer may write, checkout-relative POSIX paths, sorted.
	 */
	readonly paths: ReadonlyArray<string>;
	/**
	 * Every other changed path, sorted: outside every bundle root (the knowledge repository's own machinery, such as
	 * its root `okfit.toml`, workflows or README) or under a bundle the consumer may only read. Never carried; left in
	 * place for the caller to name.
	 */
	readonly notCarried: ReadonlyArray<string>;
	/**
	 * The checkout-relative POSIX bundle root directories (`alpha`, `teams/beta`) holding at least one of `paths`. A
	 * directory, not a set name: a consumer can rename a checkout's bundle, and a directory is what survives.
	 */
	readonly bundles: ReadonlyArray<string>;
}

/**
 * Every git call in a checkout or a worktree of it runs here: the checkout is another repository's content, so the
 * kit's untrusted mode, its discovery read once per wrapped segment. `GIT_NO_LAZY_FETCH` keeps a read over a missing
 * object from fetching it through a promisor remote (the allow-list already refuses one; this is the second wall).
 * The mode itself pins the object store (replace refs, the grafts file, the commit-graph), so a checkout's own
 * `refs/replace/*`, `.git/info/grafts` and forged `commit-graph` cannot answer for a commit.
 *
 * @internal
 */
export const inCheckout = Git.withRunOptions({
	untrusted: { reuse: "scope" },
	env: { GIT_NO_LAZY_FETCH: "1" },
	unset: REPOSITORY_VARIABLES,
});

const GENERATED = new Set(["index.md", "log.md"]);

/**
 * A full object id, SHA-1 or SHA-256: the only commit name okfit hands git near a checkout besides a full ref, so a
 * ref the checkout plants under a shorter name git's lookup ranks higher can never answer for it.
 *
 * @internal
 */
export const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const posix = (path: string): string => (sep === "/" ? path : path.split(sep).join("/"));

const within = (root: string, path: string): boolean => root === "" || path.startsWith(`${root}/`);

/**
 * Whether a checkout-relative POSIX path lies under one of the bundle `roots` (lexically).
 *
 * @internal
 */
export const underRoots = (path: string, roots: ReadonlyArray<string>): boolean =>
	roots.some((root) => within(root, path));

/**
 * The checkout-relative POSIX root directories of the set's bundles in this checkout.
 *
 * @internal
 */
export const bundleRootsOf = (
	checkout: Pick<CheckoutEntry, "name" | "path" | "real">,
	set: Pick<BundleSet, "bundles">,
	options: { readonly writable?: boolean } = {},
): ReadonlyArray<string> => {
	const dir = checkout.real ?? checkout.path;
	return set.bundles.flatMap((bundle) =>
		Option.isSome(bundle.checkout) &&
		bundle.checkout.value === checkout.name &&
		(options.writable !== true || bundle.access === "read-write")
			? [posix(relative(dir, bundle.realRoot ?? bundle.root))]
			: [],
	);
};

/**
 * Whether a checkout-relative POSIX path is a file `okfit sync` generates: an `index.md` or `log.md` at any depth
 * inside one of the bundle `roots`. The same name outside every bundle root is an ordinary file.
 *
 * @internal
 */
export const isGenerated = (path: string, roots: ReadonlyArray<string>): boolean =>
	GENERATED.has(path.slice(path.lastIndexOf("/") + 1)) && roots.some((root) => within(root, path));

/**
 * Reads a checkout's pending edits: the tracked paths that differ from `HEAD` (staged or not) and the untracked files
 * git does not ignore, in the checkout itself and not the consumer, read with rename detection off so both sides of a
 * staged rename are listed. `index.md` and `log.md` at any depth inside a bundle root the consumer may write are
 * generated and left out. Of the rest, only a path under the root of a bundle the consumer may write (as the boundary
 * resolver placed it) that does not leave that root through a symbolic link ({@link escapesRoot}, the bundle
 * confinement rule), and that lies in no bundle whose own config makes it read-only, is carried (`paths`); every other one, a generated file of a read-only bundle included, is
 * `notCarried`. `bundles` names the writable root directories of the set's bundles in this checkout that hold a
 * carried path.
 *
 * @public
 */
export const collectEdits = (
	checkout: Pick<CheckoutEntry, "name" | "path" | "real">,
	set: Pick<BundleSet, "bundles">,
): Effect.Effect<CheckoutEdits, MountGitError, Git | FileSystem.FileSystem | Path.Path> => {
	const dir = checkout.real ?? checkout.path;
	const fail = (operation: string) => (cause: { readonly message: string }) =>
		untrustedConfig(checkout, cause) ??
		new MountGitError({
			checkout: checkout.path,
			operation,
			message: scrubbedFailureText(cause, [[dir, "<checkout>"]]),
		});
	const writable = bundleRootsOf(checkout, set, { writable: true });
	/** Under a writable root, and not out of it through a link: the root's directory is the checkout's real one joined. */
	const carried = (path: string, held: ReadonlySet<string>) =>
		Effect.gen(function* () {
			const root = writable.find((candidate) => within(candidate, path));
			if (root === undefined || held.has(path)) return false;
			const inside = root === "" ? path : path.slice(root.length + 1);
			return !(yield* escapesRoot(join(dir, root), inside.replace(/\/$/, "")));
		});

	/** The changed paths that lie in a bundle whose own config makes it read-only, inside one the consumer may write. */
	const heldIn = (changed: ReadonlyArray<string>) =>
		Effect.gen(function* () {
			const held = new Set<string>();
			for (const entry of set.bundles) {
				const [root] = bundleRootsOf(checkout, { bundles: [entry] }, { writable: true });
				if (root === undefined) continue;
				const files = new Map(
					changed.filter((path) => within(root, path)).map((path) => [join(dir, path), path] as const),
				);
				for (const file of (yield* heldFiles(entry, [...files.keys()])).keys()) held.add(files.get(file) ?? "");
			}
			return held;
		});

	return Effect.gen(function* () {
		const git = yield* Git;
		const state = yield* git.workTreeState(dir).pipe(Effect.mapError(fail("edits")));
		if (state.head === undefined) {
			return yield* new MountGitError({
				checkout: checkout.path,
				operation: "edits",
				message: "the checkout has no commit yet, so there is nothing to compare against",
			});
		}
		// Rename detection off (`--no-renames`), so a staged rename lists both its sides and each is judged on its own: a
		// rename from outside every bundle root is a deletion there (never carried) and an addition inside.
		const changed = yield* git
			.workingChanges(dir, { relative: true, renames: false })
			.pipe(Effect.mapError(fail("edits")));
		const held = yield* heldIn(changed);
		const edited = changed.filter((path) => held.has(path) || !isGenerated(path, writable)).sort();
		const verdicts = yield* Effect.forEach(edited, (path) => carried(path, held));
		const paths = edited.filter((_, index) => verdicts[index]);
		const notCarried = edited.filter((_, index) => !verdicts[index]);
		const bundles = writable.filter((root) => paths.some((path) => within(root, path))).sort();
		return { head: state.head, paths, notCarried, bundles };
	}).pipe(inCheckout);
};

/**
 * The edits did not replay onto the followed branch. `paths` are the files whose edits conflict with what the branch
 * changed (git left conflict markers in them, or refused the patch outright); an empty `paths` means the checkout's
 * `HEAD` moved since its edits were read, so they must be read again before anything replays.
 *
 * @public
 */
export class ReplayConflict extends Schema.TaggedError<ReplayConflict>()("ReplayConflict", {
	checkout: Schema.String,
	paths: Schema.Array(Schema.String),
}) {
	override get message(): string {
		return this.paths.length === 0
			? "the checkout's HEAD moved since its edits were read; read them again"
			: `the edits conflict with the followed branch in ${this.paths.join(", ")}`;
	}
}

/**
 * Text read from a checkout (a config key, a path), safe to print: its control characters (a terminal escape, a
 * newline) as `?`.
 *
 * @internal
 */
export const printable = (text: string): string => [...text].map((char) => (CONTROL.test(char) ? "?" : char)).join("");

/**
 * `text` as one word of a command a person pastes into a POSIX shell: as it is when that is safe, else single-quoted.
 *
 * @internal
 */
export const shellWord = (text: string): string =>
	/^[\w./:@%+-]+$/.test(text) && !text.startsWith("-") ? text : `'${text.replaceAll("'", "'\\''")}'`;

/**
 * The `untrusted-config` refusal's message: the refused keys, printable, never their values.
 *
 * @internal
 */
export const untrustedConfigMessage = (keys: ReadonlyArray<string>): string =>
	`the checkout's own git config sets ${keys.map(printable).join(", ")}, which okfit will not run git under`;

/** @internal */
export const untrustedConfigError = (checkout: Pick<CheckoutEntry, "path">, keys: ReadonlyArray<string>) =>
	new MountGitError({ checkout: checkout.path, operation: "untrusted-config", message: untrustedConfigMessage(keys) });

/**
 * The kit's untrusted mode refusing a step for the checkout's own config as the same `untrusted-config` refusal the
 * allow-list gives; anything else is `undefined`.
 */
const untrustedConfig = (checkout: Pick<CheckoutEntry, "path">, cause: unknown): MountGitError | undefined => {
	const keys = refusedRepositoryKeys(cause);
	return keys === undefined ? undefined : untrustedConfigError(checkout, keys);
};

/**
 * The checkout's working tree against `edits.head`, restricted to `edits.paths`: what a replay carries. The checkout's
 * `HEAD` must still be `edits.head` ({@link ReplayConflict} with no paths otherwise), and an untracked repository among
 * the edits is refused. The caller has already checked the checkout's config and opened the `inCheckout` scope.
 */
const patchOfEdits = (
	checkout: CheckoutEntry,
	edits: CheckoutEdits,
	fail: (operation: string) => (cause: { readonly message: string }) => MountGitError,
) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const dir = checkout.real ?? checkout.path;
		const head = yield* git.revParse(dir, "HEAD").pipe(Effect.mapError(fail("replay-head")));
		if (head !== edits.head) return yield* new ReplayConflict({ checkout: checkout.path, paths: [] });
		const nested = edits.paths.filter((entry) => entry.endsWith("/"));
		if (nested.length > 0) {
			return yield* new MountGitError({
				checkout: checkout.path,
				operation: "replay-nested",
				message: `${nested.map((entry) => entry.slice(0, -1)).join(", ")} is a git repository of its own inside the checkout; its files cannot be carried`,
			});
		}
		const carried = new Set(edits.paths);
		const changed = yield* git
			.workingChanges(dir, { relative: true, renames: false })
			.pipe(Effect.mapError(fail("replay-edits")));
		const exclude = changed
			.filter((entry) => !carried.has(entry))
			.map((entry) => escapePattern(entry.replace(/\/$/, "")));
		return yield* git.workTreePatch(dir, edits.head, { exclude }).pipe(Effect.mapError(fail("replay-patch")));
	});

/**
 * A checkout's edits as the patch a replay carries ({@link withReplayTree}'s), without a worktree: the checkout's own
 * config must pass the mount plumbing's allow-list first, then the same `HEAD` check, nested-repository refusal and
 * work-tree patch restricted to `edits.paths`. Every git call runs in the kit's untrusted mode.
 *
 * @internal
 */
export const editsPatch = (
	checkout: CheckoutEntry,
	edits: CheckoutEdits,
): Effect.Effect<Uint8Array, ReplayConflict | MountGitError, Git> =>
	Effect.gen(function* () {
		const dir = checkout.real ?? checkout.path;
		const fail = (operation: string) => failWith(checkout, dir, "", operation);
		const refused = yield* refusedConfigKeys(dir).pipe(Effect.mapError(fail("config-list")));
		if (refused.length > 0) return yield* untrustedConfigError(checkout, refused);
		return yield* patchOfEdits(checkout, edits, fail);
	}).pipe(inCheckout);

/**
 * Carries a checkout's edits into a temporary git worktree at `origin/<followed branch>` and runs `use` there.
 *
 * @remarks
 * In order: before any other git call, the checkout's own config (local and worktree scope) must pass the mount
 * plumbing's allow-list, else `MountGitError` `untrusted-config` naming the keys (never their values): an
 * `includeIf` that switches on only in the new worktree or on the new branch, a merge driver or filter, a URL rewrite or
 * credential helper would otherwise act during the replay; the checkout's `HEAD` must still be `edits.head` (else
 * {@link ReplayConflict} with no paths); an untracked repository among the edits is refused (it would travel as a gitlink, never its files); the patch is the
 * working tree against `edits.head` restricted to `edits.paths`, so a generated file, or anything written after the
 * edits were read, is never carried; the followed branch (`CheckoutEntry.branch`, else the remote's default, as
 * `MountPlumbing` resolves it) is fetched from the checkout's `origin` URL as written; the worktree is added in a
 * temporary directory outside the checkout on a new local branch `branch` at the commit the fetch wrote to
 * `refs/remotes/origin/<followed>`, read by that full name (never `origin/<followed>`, which a ref the checkout plants as
 * `refs/tags/origin/<followed>` or `refs/heads/origin/<followed>` would answer for), and the patch applied three-way (a
 * conflict, or a patch that does not apply, is {@link ReplayConflict} naming the paths, and `use` never runs). `use`
 * is handed the worktree's directory and that base commit's object id.
 *
 * `branch` must not exist yet in the checkout (`MountGitError` `branch-exists`). `git worktree add` prunes the
 * checkout's stale `.git/worktrees/*` entries (worktrees whose directory is gone), as git always does.
 *
 * The worktree, its directory and the local branch are removed when this returns, on success, failure and
 * interruption alike. The checkout's files and index are never written; its refs gain `origin/<followed>`. Every git
 * call runs in the kit's untrusted mode; `use` runs outside it.
 *
 * @public
 */
export const withReplayTree = <A, E, R>(
	checkout: CheckoutEntry,
	edits: CheckoutEdits,
	branch: string,
	use: (tree: string, base: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | ReplayConflict | MountGitError, R | Git | FileSystem.FileSystem | Path.Path> =>
	inTemporaryTree(checkout, edits, branch, use);

/**
 * The same temporary worktree as {@link withReplayTree}, built at `origin/<followed branch>` with nothing carried: the
 * checkout's working tree is never read (no `HEAD` comparison, no listing of its changes, no work-tree patch), so only
 * what `use` writes is in the tree. Same allow-list gate, fetch, cleanup and `branch-exists` rule.
 *
 * @internal
 */
export const withBaseTree = <A, E, R>(
	checkout: CheckoutEntry,
	branch: string,
	use: (tree: string, base: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | MountGitError, R | Git | FileSystem.FileSystem | Path.Path> =>
	// Nothing is carried, so the prepare step cannot conflict (it dies on one, below); `use` keeps its own errors.
	inTemporaryTree(checkout, undefined, branch, use);

/**
 * The same temporary worktree as {@link withBaseTree}, built at `at`, a commit okfit already holds by its object id,
 * with no network call: no remote is read and nothing is fetched. Same allow-list gate first, same `branch-exists` rule
 * and cleanup; `at` must be a full object id ({@link OBJECT_ID}) that names a commit, else `MountGitError` `base`.
 *
 * @internal
 */
export const withTreeAt = <A, E, R>(
	checkout: CheckoutEntry,
	at: string,
	branch: string,
	use: (tree: string, base: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | MountGitError, R | Git | FileSystem.FileSystem | Path.Path> =>
	inTemporaryTree(checkout, undefined, branch, use, at);

/**
 * The worktree every entry point shares: with `edits` the work-tree patch is carried (and may conflict), without it
 * nothing is. With `at` the tree is built at that commit and nothing is fetched.
 */
function inTemporaryTree<A, E, R>(
	checkout: CheckoutEntry,
	edits: CheckoutEdits,
	branch: string,
	use: (tree: string, base: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | ReplayConflict | MountGitError, R | Git | FileSystem.FileSystem | Path.Path>;
function inTemporaryTree<A, E, R>(
	checkout: CheckoutEntry,
	edits: undefined,
	branch: string,
	use: (tree: string, base: string) => Effect.Effect<A, E, R>,
	at?: string,
): Effect.Effect<A, E | MountGitError, R | Git | FileSystem.FileSystem | Path.Path>;
function inTemporaryTree<A, E, R>(
	checkout: CheckoutEntry,
	edits: CheckoutEdits | undefined,
	branch: string,
	use: (tree: string, base: string) => Effect.Effect<A, E, R>,
	at?: string,
): Effect.Effect<A, E | ReplayConflict | MountGitError, R | Git | FileSystem.FileSystem | Path.Path> {
	return Effect.gen(function* () {
		const git = yield* Git;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dir = checkout.real ?? checkout.path;
		const temp = yield* fs
			.makeTempDirectoryScoped({ prefix: "okfit-submit-" })
			.pipe(Effect.flatMap(fs.realPath), Effect.mapError(failWith(checkout, dir, "", "temp-directory")));
		const tree = path.join(temp, "tree");
		const fail = (operation: string) => failWith(checkout, dir, tree, operation);
		const refuse = (operation: string, message: string) =>
			new MountGitError({ checkout: checkout.path, operation, message });
		let created = false;

		const prepare = Effect.gen(function* () {
			if (!GitRef.isBranchName(branch)) return yield* refuse("validate", `"${branch}" is not a valid branch name`);
			// The first git call: the checkout's own config may hold only what git writes for a checkout, the mount plumbing's
			// allow-list. Anything else (an include that would switch on in the worktree or on the new branch, a merge driver
			// or filter `.gitattributes` would select, a URL rewrite or credential helper the fetch would use) is refused
			// here, while it is still inert. A driver or filter in the user's own global or system config is theirs to run.
			const refused = yield* refusedConfigKeys(dir).pipe(Effect.mapError(fail("config-list")));
			if (refused.length > 0) return yield* untrustedConfigError(checkout, refused);
			const patch = edits === undefined ? undefined : yield* patchOfEdits(checkout, edits, fail);

			const branchFree = Effect.gen(function* () {
				if (yield* git.refExists(dir, `refs/heads/${branch}`).pipe(Effect.mapError(fail("branch-exists")))) {
					// Git deletes no branch a worktree stands on, so the way out names it. One that cannot be listed reads as none.
					const stood = (yield* git.worktreeList(dir).pipe(Effect.orElseSucceed(() => []))).some(
						(each) => each.branch === `refs/heads/${branch}`,
					);
					const named = shellWord(branch);
					return yield* refuse(
						"branch-exists",
						stood
							? `the checkout already has a local branch "${branch}" with a worktree on it; in the checkout, find the worktree with git worktree list, save what you need from both, then run git worktree remove <path> and git branch -D ${named}, or pick another topic`
							: `the checkout already has a local branch "${branch}", and okfit cannot tell that it holds no work of yours; in the checkout, see its commits with git log ${named} --not --remotes, keep them with git branch <name> ${named} if you need them, then run git branch -D ${named}, or pick another topic`,
					);
				}
			});
			const tip =
				at !== undefined
					? yield* Effect.gen(function* () {
							// A commit okfit already resolved, named only by its object id, never by a ref.
							if (!OBJECT_ID.test(at)) return yield* refuse("base", "the base is not an object id");
							const commit = yield* git.revParse(dir, `${at}^{commit}`).pipe(Effect.mapError(fail("base")));
							if (commit !== at) return yield* refuse("base", "the base is not a commit");
							yield* branchFree;
							return at;
						})
					: yield* Effect.gen(function* () {
							const url = yield* git.remoteUrl(dir, { asWritten: true }).pipe(Effect.mapError(fail("remote-url")));
							if (Option.isNone(url)) return yield* refuse("remote-url", "the checkout has no origin remote");
							const followed = Option.isSome(checkout.branch)
								? checkout.branch.value
								: yield* followedDefault(dir, url.value).pipe(Effect.mapError(fail("follow-state")));
							if (followed === "") return yield* refuse("follow-state", "the remote names no default branch to follow");
							// A name from config or from the remote's own HEAD goes into a refspec: it must be a plain branch name.
							if (!GitRef.isBranchName(followed))
								return yield* refuse("follow-state", "the followed branch is not a valid branch name");
							yield* git
								.fetch(dir, {
									remote: url.value,
									ref: `+refs/heads/${followed}:refs/remotes/origin/${followed}`,
									recurseSubmodules: false,
								})
								.pipe(
									Effect.mapError((error) =>
										error._tag === "UnknownRefError"
											? refuse("fetch", `the branch "${followed}" no longer exists on the remote`)
											: fail("fetch")(error),
									),
								);
							yield* branchFree;

							// The base by its full ref, as an object id: a short `origin/<followed>` is git's lookup, which ranks a planted
							// `refs/origin/...`, `refs/tags/origin/...` or `refs/heads/origin/...` above the tracking ref just fetched.
							const tip = yield* git
								.revParse(dir, `refs/remotes/origin/${followed}^{commit}`)
								.pipe(Effect.mapError(fail("base")));
							if (!OBJECT_ID.test(tip)) return yield* refuse("base", "the fetched followed branch is not a commit");
							return tip;
						});
			yield* git.worktreeAdd(dir, tree, { ref: tip, detach: true }).pipe(Effect.mapError(fail("worktree-add")));
			yield* git.branchCreate(tree, branch, { checkout: true }).pipe(Effect.mapError(fail("branch-create")));
			created = true;
			if (patch === undefined) return tip;
			yield* git
				.apply(tree, patch, { threeWay: true })
				.pipe(
					Effect.mapError((error) =>
						error._tag === "ApplyConflictError" || error._tag === "PatchDoesNotApplyError"
							? new ReplayConflict({ checkout: checkout.path, paths: error.paths })
							: fail("apply")(error),
					),
				);
			return tip;
		}).pipe(inCheckout);

		// Registered before the worktree exists, so a step that fails or is interrupted half way still has its leftovers removed.
		yield* Effect.addFinalizer(() =>
			Effect.gen(function* () {
				yield* git.worktreeRemove(dir, tree, { force: true }).pipe(Effect.ignore);
				if (created) yield* git.branchDelete(dir, branch, { force: true }).pipe(Effect.ignore);
			}).pipe(inCheckout),
		);
		const base = yield* edits === undefined ? prepare.pipe(Effect.catchTag("ReplayConflict", Effect.die)) : prepare;
		return yield* use(tree, base);
	}).pipe(Effect.scoped);
}

/**
 * A git failure on the checkout, its own paths and the worktree's left out of the message.
 *
 * @internal
 */
export const failWith =
	(checkout: Pick<CheckoutEntry, "path">, dir: string, tree: string, operation: string) =>
	(cause: { readonly message: string }) => {
		const refused = untrustedConfig(checkout, cause);
		if (refused !== undefined) return refused;
		const worktree: ReadonlyArray<readonly [string, string]> = tree === "" ? [] : [[tree, "<worktree>"]];
		return new MountGitError({
			checkout: checkout.path,
			operation,
			message: scrubbedFailureText(cause, [...worktree, [dir, "<checkout>"]]),
		});
	};

/**
 * The remote's default branch, the way `MountPlumbing` asks for it: `origin/HEAD` or the checked-out branch offline
 * (`followState`), else the remote's own `HEAD` over the network at the checkout's URL. `""` when none is named.
 */
const followedDefault = (dir: string, url: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const offline = yield* git.followState(dir, { offline: true });
		if (Option.isSome(offline) && offline.value.following !== "") return offline.value.following;
		const head = yield* git.remoteHead(dir, url);
		return Option.match(head, { onNone: () => "", onSome: (ref) => ref.replace(/^refs\/heads\//, "") });
	});
