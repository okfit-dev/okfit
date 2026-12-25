import { Git, GitRef } from "@effected/git";
import type { Effect } from "effect";
import { Effect as E, FileSystem, Option, Path, Result } from "effect";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import { MountGitError, escapePattern, refusedConfigKeys } from "../mounts/plumbing.js";
import {
	OBJECT_ID,
	bundleRootsOf,
	failWith,
	inCheckout,
	printable,
	shellWord,
	untrustedConfigError,
} from "../submit/edits.js";
import type { InFlightEntry } from "../submit/inflight.js";
import type { SubmitPolicy } from "../submit/policy.js";
import { isTopic } from "../submit/policy.js";
import type { Signing } from "../submit/signing.js";

/**
 * What settle needs to work on one checkout: where it is and which repository it follows, the commit its followed
 * branch stood at when settle read it, and how a commit there is made and signed.
 *
 * @internal
 */
export interface SettleJob {
	readonly checkout: CheckoutEntry;
	/** The checkout's directory, as the set placed it (`CheckoutEntry.real`). */
	readonly dir: string;
	/** The checkout's git directory. */
	readonly gitDir: string;
	/** The checkout's `origin` URL as written: every fetch and push names it. */
	readonly url: string;
	readonly followed: string;
	/** The fetched `origin/<followed>` commit settle read. */
	readonly base: string;
	readonly set: Pick<BundleSet, "bundles">;
	readonly policy: SubmitPolicy;
	readonly signing: Signing;
	/** The consumer repository a commit trailer names: only a public one. */
	readonly consumer: Option.Option<string>;
}

/**
 * The `operation` of each refusal settle makes about an entry or its pull request, one per cause: what a caller
 * dispatches on (never the message).
 *
 * @internal
 */
export const REFUSAL = {
	/** The branch pattern has no namespace (a literal prefix ending in `/`). */
	noNamespace: "entry-namespace",
	/** The entry fails {@link validateEntry} for its topic, branch or pushed commit. */
	invalidEntry: "invalid-entry",
	/** The entry's local commit is not an object id. */
	invalidCommit: "entry-commit",
	/** The entry records no commit okfit pushed (nor a local one, where one is needed). */
	noCommit: "no-recorded-commit",
	/** Git no longer has the commit okfit pushed, and the entry's branch did not bring it back. */
	goneCommit: "pushed-commit-gone",
	/** The entry records no pull request number. */
	noPullRequest: "no-pull-request",
	/** The pull request is not this repository's for the entry's branch into the followed one. */
	notOurs: "not-ours",
	/** The rebuilt change reaches outside the writable bundles. */
	outsideRoots: "rebuild-outside-roots",
	/** The checkout's origin is a repository on this machine, which settle never pushes to. */
	lease: "lease",
} as const;

/** A refusal as a `MountGitError`: a fixed message, never record or GitHub text. */
export const refusal = (job: Pick<SettleJob, "checkout">, operation: string, message: string) =>
	new MountGitError({ checkout: job.checkout.path, operation, message });

/** Whether the checkout's git still has `commit`. */
const hasCommit = (job: Pick<SettleJob, "checkout" | "dir">, commit: string) =>
	E.gen(function* () {
		const git = yield* Git;
		return Option.isSome(yield* git.objectInfo(job.dir, commit));
	}).pipe(inCheckout, E.mapError(failWith(job.checkout, job.dir, "", "read-commit")));

/**
 * Fails when git no longer has `pushed`, the commit okfit pushed for `topic`: nothing else tells what the change was.
 * The way on is the user's, so the message says it whole. The caller has asked the remote for the entry's branch.
 *
 * @internal
 */
export const requirePushed = (job: Pick<SettleJob, "checkout" | "dir">, topic: string, pushed: string) =>
	E.gen(function* () {
		if (yield* hasCommit(job, pushed)) return;
		const drop = `okfit bundles settle ${shellWord(printable(job.checkout.name))} --drop ${topic}`;
		return yield* refusal(
			job,
			REFUSAL.goneCommit,
			`git no longer has the commit okfit pushed for ${topic}, and its branch does not bring it back, so okfit cannot tell what the change was: it pushed nothing and left the working files as they are. If the user agrees to forget the entry, run ${drop}, then submit what the checkout holds as a new change`,
		);
	});

/** What {@link validateEntry} vouches for. */
export interface ValidEntry {
	readonly branch: string;
	/** The recorded pushed commit, an object id when present. */
	readonly pushed: Option.Option<string>;
}

/**
 * Whether a branch pattern puts okfit's branches under a namespace: before the first `{topic}` it has a literal,
 * non-empty prefix that holds no placeholder and ends in `/` (`okf/{topic}`). Without one (`{topic}`, `rel{topic}`) a
 * record's topic could spell any branch, so settle, which force-pushes, refuses.
 *
 * @internal
 */
export const hasNamespace = (pattern: string): boolean => {
	const at = pattern.indexOf("{topic}");
	if (at < 1) return false;
	const prefix = pattern.slice(0, at);
	return prefix.endsWith("/") && !/[{}]/.test(prefix);
};

/**
 * Whether an in-flight record's entry names okfit's own branch, and nothing else: a record is a file in the git
 * directory, so a hostile one could aim a fetch or a force push at any branch. Refuses (`MountGitError` `invalid-entry`, a
 * fixed message, no record text) unless the branch pattern has a namespace, the topic is a topic, the branch is exactly what `branchFor` gives that topic
 * under the policy's pattern (the pattern with `{topic}` replaced, or that name with the `-N` suffix `branchFor` adds
 * from 2 on), it is a valid branch name, it is not the followed branch (compared without case), and a recorded pushed
 * commit is an object id. Nothing is fetched or pushed before this passes.
 *
 * @internal
 */
export const checkEntry = (job: SettleJob, entry: InFlightEntry): Result.Result<ValidEntry, MountGitError> => {
	const refuse = (message: string) => Result.fail(refusal(job, REFUSAL.invalidEntry, message));
	if (!hasNamespace(job.policy.branchPattern)) {
		return Result.fail(
			refusal(
				job,
				REFUSAL.noNamespace,
				"the repository's branch pattern has no namespace (a literal prefix ending in `/`), so okfit will not rewrite a branch",
			),
		);
	}
	if (!isTopic(entry.topic)) return refuse("the in-flight entry's topic is not a topic");
	const base = job.policy.branchPattern.split("{topic}").join(entry.topic);
	const suffix = entry.branch.startsWith(`${base}-`) ? entry.branch.slice(base.length + 1) : undefined;
	const shaped = entry.branch === base || (suffix !== undefined && /^(?:[2-9]|[1-9][0-9]+)$/.test(suffix));
	if (!shaped || !GitRef.isBranchName(entry.branch)) {
		return refuse("the in-flight entry's branch is not the branch okfit names for its topic");
	}
	if (entry.branch.toLowerCase() === job.followed.toLowerCase()) {
		return refuse("the in-flight entry's branch is the followed branch");
	}
	if (Option.isSome(entry.pushedCommit) && !OBJECT_ID.test(entry.pushedCommit.value)) {
		return refuse("the in-flight entry's pushed commit is not an object id");
	}
	return Result.succeed({ branch: entry.branch, pushed: entry.pushedCommit });
};

/**
 * {@link checkEntry} as an effect: what every caller that fetches, pushes or reads a patch for an entry runs first.
 *
 * @internal
 */
export const validateEntry = (job: SettleJob, entry: InFlightEntry): Effect.Effect<ValidEntry, MountGitError> =>
	E.fromResult(checkEntry(job, entry));

/**
 * The checkout's own config may hold only what git writes for a checkout (the mount plumbing's allow-list): the first
 * thing settle runs against a checkout, before any other git call, the network-facing ones included.
 *
 * @internal
 */
export const assertAllowed = (job: SettleJob) =>
	E.gen(function* () {
		const refused = yield* refusedConfigKeys(job.dir).pipe(
			inCheckout,
			E.mapError(failWith(job.checkout, job.dir, "", "config-list")),
		);
		if (refused.length > 0) return yield* untrustedConfigError(job.checkout, refused);
	});

/** The remote-tracking ref a branch is fetched into, and a push to it is measured against. */
export const trackingRef = (branch: string): string => `refs/remotes/origin/${branch}`;

/**
 * Fetches `branch` of the checkout's origin into its tracking ref and reads it: none when the branch is gone from the
 * remote. `cwd` is the checkout or one of its worktrees.
 *
 * @internal
 */
export const fetchTip = (job: SettleJob, cwd: string, branch: string) =>
	E.gen(function* () {
		const git = yield* Git;
		const fail = failWith(job.checkout, job.dir, cwd === job.dir ? "" : cwd, "lease-fetch");
		const fetched = yield* git
			.fetch(cwd, { remote: job.url, ref: `+refs/heads/${branch}:${trackingRef(branch)}`, recurseSubmodules: false })
			.pipe(
				E.as(true),
				E.catchTag("UnknownRefError", () => E.succeed(false)),
				E.mapError(fail),
			);
		if (!fetched) return Option.none<string>();
		return Option.some(yield* git.revParse(cwd, trackingRef(branch)).pipe(E.mapError(fail)));
	}).pipe(inCheckout);

/** Removes the tracking ref a fetch wrote, so settle leaves no ref of its own behind. Never fails. */
export const dropTracking = (job: SettleJob, branch: string) =>
	E.gen(function* () {
		const git = yield* Git;
		yield* git.branchDelete(job.dir, `origin/${branch}`, { force: true, remote: true });
	}).pipe(inCheckout, E.ignore);

/** `index.md` and `log.md` at any depth inside a writable bundle root: the generated files, never carried. */
const generatedExcludes = (roots: ReadonlyArray<string>): ReadonlyArray<string> =>
	roots.flatMap((root) =>
		["index.md", "log.md"].map((name) => (root === "" ? `**/${name}` : `${escapePattern(root)}/**/${name}`)),
	);

/**
 * The commit an entry's change is read from: its local commit, or (for an entry whose local commit is gone) the commit
 * okfit pushed, after fetching its branch from the checkout's origin (without `fetch`, only when git no longer has it). The record's names are vetted first
 * ({@link validateEntry}).
 */
const sourceCommit = (job: SettleJob, entry: InFlightEntry, fetch: boolean) =>
	E.gen(function* () {
		const valid = yield* validateEntry(job, entry);
		const refuse = (operation: string, message: string) => refusal(job, operation, message);
		if (entry.localCommit !== "") {
			if (!OBJECT_ID.test(entry.localCommit)) {
				return yield* refuse(REFUSAL.invalidCommit, "the in-flight entry's commit is not an object id");
			}
			return entry.localCommit;
		}
		if (Option.isNone(valid.pushed)) {
			return yield* refuse(REFUSAL.noCommit, "the in-flight entry has no recorded commit");
		}
		const { value } = valid.pushed;
		if (!fetch && (yield* hasCommit(job, value))) return value;
		const tip = yield* fetchTip(job, job.dir, valid.branch).pipe(E.ensuring(dropTracking(job, valid.branch)));
		yield* requirePushed(job, entry.topic, value);
		if (Option.isNone(tip)) return yield* refuse("fetch", "the entry's branch no longer exists on the remote");
		return value;
	});

/**
 * The entry's change as a patch against its own parent, the generated files (`index.md`, `log.md` of a writable bundle)
 * left out.
 *
 * @remarks
 * For an entry with a `localCommit` that commit's diff against its first parent; for one without, the diff of its
 * `pushedCommit` against its parent, after fetching its branch from the checkout's origin (the tracking ref the fetch
 * writes is removed again). An entry that fails {@link validateEntry}, or has neither commit, fails `MountGitError`
 * before anything is fetched. The commit is read in a temporary detached worktree (the kit has no commit-to-parent
 * patch, only the working tree against a ref), removed when this returns; nothing of the checkout's own files or index
 * is read or written. Every git call runs in the kit's untrusted mode after the checkout's own config passes the mount
 * plumbing's allow-list. With `fetch: false` nothing is fetched: the pushed commit must already be in the checkout's
 * object store (a commit that is not fails `MountGitError` `worktree-add`).
 *
 * @internal
 */
export const entryPatch = (
	job: SettleJob,
	entry: InFlightEntry,
	options: { readonly fetch?: boolean } = {},
): Effect.Effect<Uint8Array, MountGitError, Git | FileSystem.FileSystem | Path.Path> =>
	E.gen(function* () {
		yield* assertAllowed(job);
		const commit = yield* sourceCommit(job, entry, options.fetch !== false);
		return yield* patchAt(job, commit);
	});

/**
 * A temporary detached worktree of the checkout at `ref`, removed with the scope: its directory. A failure to add it is
 * `worktree-add`.
 *
 * @internal
 */
export const detachedTree = (job: Pick<SettleJob, "checkout" | "dir">, ref: string) =>
	E.gen(function* () {
		const git = yield* Git;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const fail = (operation: string, tree = "") => failWith(job.checkout, job.dir, tree, operation);
		const temp = yield* fs
			.makeTempDirectoryScoped({ prefix: "okfit-settle-" })
			.pipe(E.flatMap(fs.realPath), E.mapError(fail("temp-directory")));
		const tree = path.join(temp, "tree");
		yield* E.addFinalizer(() => git.worktreeRemove(job.dir, tree, { force: true }).pipe(inCheckout, E.ignore));
		yield* git
			.worktreeAdd(job.dir, tree, { ref, detach: true })
			.pipe(inCheckout, E.mapError(fail("worktree-add", tree)));
		return tree;
	});

/** `commit`'s diff against its first parent, generated files left out, read in a temporary detached worktree. */
const patchAt = (job: SettleJob, commit: string) =>
	E.gen(function* () {
		const git = yield* Git;
		const tree = yield* detachedTree(job, commit);
		const exclude = generatedExcludes(bundleRootsOf(job.checkout, job.set, { writable: true }));
		return yield* git
			.workTreePatch(tree, `${commit}^1`, { exclude })
			.pipe(inCheckout, E.mapError(failWith(job.checkout, job.dir, tree, "entry-patch")));
	}).pipe(E.scoped);

/**
 * What `commit` changes in `paths` against its first parent, as a patch: for the working edits set aside as a commit.
 *
 * @internal
 */
export const pathsPatch = (job: Pick<SettleJob, "checkout" | "dir">, commit: string, paths: ReadonlyArray<string>) =>
	E.gen(function* () {
		const git = yield* Git;
		const tree = yield* detachedTree(job, commit);
		return yield* git
			.workTreePatch(tree, `${commit}^1`, { include: [...paths] })
			.pipe(inCheckout, E.mapError(failWith(job.checkout, job.dir, tree, "entry-patch")));
	}).pipe(E.scoped);

/**
 * A recorded local commit's change as a patch, for an entry that is being dropped: unlike {@link entryPatch} the
 * entry's own names are not vetted (a dropped entry may be one that fails {@link validateEntry}); the commit must be an
 * object id, nothing is fetched, and the checkout's own config must pass the allow-list.
 *
 * @internal
 */
export const commitPatch = (
	job: SettleJob,
	commit: string,
): Effect.Effect<Uint8Array, MountGitError, Git | FileSystem.FileSystem | Path.Path> =>
	E.gen(function* () {
		yield* assertAllowed(job);
		if (!OBJECT_ID.test(commit)) {
			return yield* refusal(job, REFUSAL.invalidCommit, "the in-flight entry's commit is not an object id");
		}
		return yield* patchAt(job, commit);
	});
