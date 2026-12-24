import type { SigningFailedError } from "@effected/git";
import { Git, GitRemote } from "@effected/git";
import type { GitHubError, GitHubGraphQLError, PullRequestInfo, Repo } from "@effected/github";
import { PullRequest } from "@effected/github";
import type { FileSystem, Path } from "effect";
import { Effect, Option, Result, Schedule } from "effect";
import type { MountGitError } from "../mounts/plumbing.js";
import { filesOf, plumb } from "../submit/blobs.js";
import {
	OBJECT_ID,
	bundleRootsOf,
	failWith,
	inCheckout,
	isGenerated,
	underRoots,
	withBaseTree,
} from "../submit/edits.js";
import type { InFlightEntry } from "../submit/inflight.js";
import type { SubmitInvalid, SubmitNothing, SubmitOutsideRoots, SubmitSigningTimeout } from "../submit/publish.js";
import { REPLAY_PREFIX, commitTree, retitled } from "../submit/publish.js";
import type { TreeVerdict } from "../submit/verifyTree.js";
import { missingFrom } from "../submit/whole.js";
import type { SettleJob } from "./change.js";
import {
	REFUSAL,
	assertAllowed,
	dropTracking,
	entryPatch,
	fetchTip,
	refusal,
	requirePushed,
	validateEntry,
} from "./change.js";
import { hasTrailers } from "./trust.js";

/**
 * What rebuilding an entry's change on the moved base came to.
 *
 * @internal
 */
export type RebuildResult =
	/**
	 * Pushed; `autoMerge` is whether the auto-merge re-request was made and succeeded (false when not asked for).
	 * `removed` is the files whose change the pushed commit had and this one leaves out, as `mayRemove` allowed.
	 */
	| {
			readonly _tag: "Pushed";
			readonly pushedCommit: string;
			readonly autoMerge: boolean;
			readonly removed: ReadonlyArray<string>;
	  }
	/** Nothing pushed: `extra`, the whole change, lacks what the pushed commit changed in these files. */
	| { readonly _tag: "Incomplete"; readonly paths: ReadonlyArray<string> }
	| { readonly _tag: "Conflict"; readonly paths: ReadonlyArray<string> }
	| { readonly _tag: "Invalid"; readonly verdict: TreeVerdict }
	/** The branch holds a commit okfit did not push; `head` is what it holds, left out unless it is an object id. */
	| { readonly _tag: "Foreign"; readonly head?: string }
	| { readonly _tag: "InQueue" }
	/** Merged or closed (or its branch deleted) since settle read it. */
	| { readonly _tag: "NotOpen" }
	| { readonly _tag: "SigningUnavailable" }
	/** The followed branch already holds the entry's change: the replay changes nothing but generated files. */
	| { readonly _tag: "Nothing" };

/** A `Foreign` answer; the head is carried only when it is an object id (it is read from the remote or GitHub). */
const foreign = (head: string | undefined): Extract<RebuildResult, { readonly _tag: "Foreign" }> => ({
	_tag: "Foreign",
	...(head !== undefined && OBJECT_ID.test(head) ? { head } : {}),
});

/** The pull request is the one this checkout's repository holds for okfit's own branch, into the followed branch. */
const isOurs = (job: SettleJob, entry: InFlightEntry, info: PullRequestInfo): boolean => {
	if (Option.isNone(entry.pr) || info.number !== entry.pr.value) return false;
	if (info.head !== entry.branch || info.base !== job.followed) return false;
	// The head is a branch of the pull request's own repository: a fork's (or a deleted head repository) is not okfit's.
	if (Option.isNone(info.headRepo) || info.headRepo.value.fork) return false;
	// The address names the repository the pull request lives in: this checkout's.
	const [host, owner, name, kind] = URL.canParse(info.url)
		? [new URL(info.url).host, ...new URL(info.url).pathname.split("/").filter((part) => part !== "")]
		: [];
	return kind === "pull" && `${host}/${owner}/${name}`.toLowerCase() === job.checkout.repo.toLowerCase();
};

/**
 * What the checkout's object store holds under `commit`, proven to hash to that id (the kit's `readObject` re-hashes
 * the bytes it reads): its parents and its message, read from those bytes and never from `git log` or `rev-parse`, which
 * trust a forged commit-graph, grafts or replace refs. `Option.none` when the id names no commit.
 */
const verifiedCommit = (job: SettleJob, tree: string, commit: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const object = yield* git.readObject(tree, commit);
		if (Option.isNone(object) || object.value.type !== "commit") return Option.none();
		const text = object.value.text;
		const split = text.indexOf("\n\n");
		const headers = (split === -1 ? text : text.slice(0, split)).split("\n");
		return Option.some({
			parents: headers.filter((line) => line.startsWith("parent ")).length,
			message: split === -1 ? "" : text.slice(split + 2),
		});
	}).pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, tree, "lease-shape")));

/**
 * Whether `commit` is exactly one commit beyond `base` (the commit the tree was built on, captured by okfit itself): its
 * verified bytes name one parent ({@link verifiedCommit}), and nothing but itself is reachable from it that `base` does
 * not already hold. Every git call here runs with the checkout's replace refs, grafts file and commit-graph off
 * (`inCheckout`). Any failure to read is a typed error, never "no parent".
 */
const isOneCommitBeyond = (job: SettleJob, tree: string, commit: string, base: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const found = yield* verifiedCommit(job, tree, commit);
		if (Option.isNone(found) || found.value.parents !== 1) return false;
		return (
			(yield* git
				.aheadBehind(tree, base, commit)
				.pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, tree, "lease-shape")))).behind === 1
		);
	});

/**
 * Whether a commit message carries okfit's trailer for `topic` ({@link hasTrailers}). Text anyone can write: it
 * separates okfit's commits from a person's ordinary ones, and proves nothing about who made it.
 */
const hasTopicTrailer = (message: string, topic: string): boolean => hasTrailers(message, [`Okfit-Topic: ${topic}`]);

/** How often the branch is read again when the read after a failed push fails too: 0.5, 1 and 2 seconds apart. */
const REREAD = { times: 3, schedule: Schedule.exponential("500 millis") };

type LeaseResult =
	| { readonly _tag: "Pushed"; readonly info: PullRequestInfo }
	| Exclude<
			RebuildResult,
			{ readonly _tag: "Pushed" | "Conflict" | "Incomplete" | "Invalid" | "SigningUnavailable" | "Nothing" }
	  >;

/**
 * The one force push settle makes, to `refs/heads/<entry.branch>` and nowhere else, under a lease. Private to this
 * module: it trusts that {@link validateEntry} has passed for `entry`, which `rebuildEntry` ensures.
 *
 * @remarks
 * The push carries an explicit lease, `--force-with-lease=refs/heads/<branch>:<pushedCommit>` (the kit's `expect`), which
 * needs no tracking ref and so works against a bare URL. In order: fetch the branch into okfit's own tracking ref
 * (`trackingRef`) and require it to be `pushedCommit`
 * (else `Foreign`), require it to be one commit carrying okfit's trailer on the base (one parent, one commit beyond, an
 * `Okfit-Topic` trailer for the entry's topic; else `Foreign`), re-read the pull request, which must be this repository's, headed at the entry's branch and based on
 * the followed one (else a refusal), open (else `NotOpen`), out of the merge queue (else `InQueue`) and headed at
 * `pushedCommit` (else `Foreign`), then push. A push the lease refuses (the branch moved after the fetch) is
 * `Foreign`. Never `force: true`. A push that reports failure is `Pushed` when
 * the branch, read again, holds `made`; while it cannot be read, the push's own failure is the answer.
 */
const leasePush = (job: SettleJob, entry: InFlightEntry, pushed: string, tree: string, base: string, made: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const pulls = yield* PullRequest;
		const { branch } = entry;
		if (Option.isNone(entry.pr)) return yield* refusal(job, REFUSAL.noPullRequest, "the entry records no pull request");
		if (Option.isSome(Option.flatMap(GitRemote.parse(job.url), GitRemote.localPath))) {
			return yield* refusal(job, REFUSAL.lease, "refusing to push to a local repository");
		}

		const tip = yield* fetchTip(job, tree, branch);
		if (Option.isNone(tip)) return { _tag: "NotOpen" } as const satisfies LeaseResult;
		if (tip.value !== pushed) return foreign(tip.value);

		// The branch is okfit's own only if it is one commit on history the followed branch already holds, and that
		// commit is one okfit's submit made for this topic (the namespace comes from a config file an agent can edit).
		if (!(yield* isOneCommitBeyond(job, tree, pushed, base))) return foreign(pushed);
		// The message is read from the commit's hash-verified bytes, never from `git log`.
		const replaced = yield* verifiedCommit(job, tree, pushed);
		if (Option.isNone(replaced)) return foreign(pushed);
		if (!hasTopicTrailer(replaced.value.message, entry.topic)) return foreign(pushed);

		const info = yield* pulls.get(entry.pr.value);
		if (!isOurs(job, entry, info)) {
			return yield* refusal(job, REFUSAL.notOurs, "the pull request is not this repository's for the entry's branch");
		}
		if (info.merged || info.state === "closed") return { _tag: "NotOpen" } as const satisfies LeaseResult;
		const state = yield* pulls.mergeState(entry.pr.value);
		if (Option.isSome(state.mergeQueueEntry)) return { _tag: "InQueue" } as const satisfies LeaseResult;
		if (info.headSha !== pushed) return foreign(info.headSha);

		// `made` is the commit this push sends (the one the rebuild just made, never `HEAD` read again): what the remote
		// branch holds afterwards when the push landed.
		const sent = yield* git
			.push(tree, {
				remote: job.url,
				refspec: `HEAD:refs/heads/${branch}`,
				expect: { ref: `refs/heads/${branch}`, sha: pushed },
			})
			.pipe(
				inCheckout,
				Effect.as("pushed" as const),
				Effect.catchTag("NonFastForwardError", () => Effect.succeed("refused" as const)),
				Effect.mapError(failWith(job.checkout, job.dir, tree, "push")),
				Effect.result,
			);
		if (Result.isFailure(sent)) {
			// A failed push is not proof the remote refused it (the connection can drop after the ref moved): the branch
			// read again by its full ref decides. Holding the commit just made, it was pushed. A read that fails is tried
			// again; one that answers is final. Longer than that, the push counts as failed, and the next run knows the
			// commit by what `beforePush` recorded.
			const head = yield* fetchTip(job, tree, branch).pipe(
				Effect.retry(REREAD),
				Effect.orElseSucceed(() => Option.none<string>()),
			);
			if (Option.contains(head, made) && OBJECT_ID.test(made)) {
				return { _tag: "Pushed", info } as const satisfies LeaseResult;
			}
			return yield* Effect.fail(sent.failure);
		}
		if (sent.success === "refused") {
			const head = yield* fetchTip(job, tree, branch).pipe(Effect.orElseSucceed(() => Option.none<string>()));
			return foreign(Option.getOrUndefined(head));
		}
		return { _tag: "Pushed", info } as const satisfies LeaseResult;
	});

type Commit = ReturnType<typeof commitTree>;

/** What rebuilding can fail with beyond the results: the typed git failures, GitHub's, and the validation's own. */
export type RebuildError =
	| MountGitError
	| GitHubError
	| GitHubGraphQLError
	| Exclude<
			Effect.Error<Commit>,
			SubmitInvalid | SubmitNothing | SubmitOutsideRoots | SubmitSigningTimeout | SigningFailedError
	  >;

/** What rebuilding needs: git, the filesystem, the pull request service for the checkout's repository, and the commit step's. */
export type RebuildServices = Git | FileSystem.FileSystem | Path.Path | PullRequest | Repo | Effect.Services<Commit>;

/**
 * Rebuilds an in-flight entry's change on the moved base in a side worktree (`withBaseTree` at `origin/<followed>`:
 * nothing is read from the checkout's working tree), regenerates and validates it, makes one commit with the original
 * message (under a new subject when `title` is given; the body and the trailers stay), and pushes it over okfit's own
 * branch under a lease.
 *
 * @remarks
 * The entry is vetted first ({@link validateEntry}); a hostile record is a `MountGitError` before anything is fetched.
 * The entry's patch ({@link entryPatch}, left out with `withEntry: false`) and then `extra` (a second patch, the
 * agent's fix or resolution) are applied three-way; a
 * conflict is `Conflict` with the paths and the tree is discarded. A clean replay that `validate` rejects is `Invalid`;
 * one that changes nothing but generated files is `Nothing`. With `withEntry: false` what `extra` came to is compared
 * with what the pushed commit changed ({@link missingFrom}): a file whose change it lacks makes it `Incomplete`, unless
 * `mayRemove`. The commit reuses the message of the commit okfit pushed.
 * After a push the pull request's auto-merge is requested again when the policy asks for it; `Pushed.autoMerge` says
 * whether that worked, and its failing never turns a push that happened into a failure. An entry with no recorded
 * pushed commit or pull request, a replay reaching outside the writable bundles, or a pull request that is not this
 * repository's for the entry's branch fails `MountGitError`. The tracking ref the lease fetches is removed again.
 *
 * @internal
 */
export const rebuildEntry = (
	job: SettleJob,
	entry: InFlightEntry,
	options: {
		readonly extra: Option.Option<Uint8Array>;
		/** How long signing may take; unset, it is not timed (a foreground submit waits for its signer). */
		readonly signTimeoutMillis?: number;
		/**
		 * Whether the entry's own change is applied before `extra`. Default true; false for an entry whose edits are all
		 * working changes (no local commit), where `extra` already holds the whole change.
		 */
		readonly withEntry?: boolean;
		/**
		 * With `withEntry: false`: whether a push may leave out what the pushed commit changed in a file. Default false: such
		 * a change is `Incomplete` and nothing is pushed.
		 */
		readonly mayRemove?: boolean;
		/**
		 * Runs with the new commit before its push is tried. A caller that records it can tell, after a push whose answer
		 * never came, a branch that holds it from one someone else pushed to.
		 */
		readonly beforePush?: (commit: string) => Effect.Effect<void>;
		/** The new commit's subject; unset, the pushed commit's message is reused whole (settle's own repairs). */
		readonly title?: string;
	},
): Effect.Effect<RebuildResult, RebuildError, RebuildServices> =>
	Effect.gen(function* () {
		const git = yield* Git;
		const pulls = yield* PullRequest;
		// Before anything network-facing: the checkout's own config must pass the allow-list.
		yield* assertAllowed(job);
		const valid = yield* validateEntry(job, entry);
		if (Option.isNone(valid.pushed)) {
			return yield* refusal(job, REFUSAL.noCommit, "the entry records no pushed commit to lease against");
		}
		const pushed = valid.pushed.value;

		// Cheap early answer, before any worktree: what the remote branch holds right now.
		const heads = yield* git
			.lsRemote(job.dir, job.url, { heads: true, patterns: [`refs/heads/${entry.branch}`] })
			.pipe(inCheckout, Effect.mapError(failWith(job.checkout, job.dir, "", "ls-remote")));
		const remote = heads.find((head) => head.ref === `refs/heads/${entry.branch}`);
		// Where the change is working edits, only the pushed commit tells what it was: with that gone too, no later settle
		// can land or withdraw the entry.
		const branchGone = Effect.gen(function* () {
			if (options.withEntry === false) yield* requirePushed(job, entry.topic, pushed);
			return { _tag: "NotOpen" } as const satisfies RebuildResult;
		});
		if (remote === undefined) return yield* branchGone;
		if (remote.sha !== pushed) return foreign(remote.sha);

		const patch = options.withEntry === false ? undefined : yield* entryPatch(job, entry);
		const writable = bundleRootsOf(job.checkout, job.set, { writable: true });
		const pinned = { ...job.checkout, branch: Option.some(job.followed) };

		return yield* withBaseTree(
			pinned,
			`${REPLAY_PREFIX}${entry.topic}`,
			// `base` is the commit the tree is built on, as okfit resolved it: the shape check measures against this id.
			(tree, base): Effect.Effect<RebuildResult, RebuildError, RebuildServices> =>
				Effect.gen(function* () {
					const inTree = (operation: string) => failWith(job.checkout, job.dir, tree, operation);
					// The branch as it stands now, and the message okfit gave its commit.
					const tip = yield* fetchTip(job, tree, entry.branch);
					if (Option.isNone(tip)) return yield* branchGone;
					if (tip.value !== pushed) return foreign(tip.value);
					yield* requirePushed(job, entry.topic, pushed);
					// A branch that is not okfit's shape is answered before anything is built.
					if (!(yield* isOneCommitBeyond(job, tree, pushed, base))) return foreign(pushed);
					const verified = yield* verifiedCommit(job, tree, pushed);
					if (Option.isNone(verified)) return foreign(pushed);
					const { message } = verified.value;

					const conflicts = yield* Effect.gen(function* () {
						if (patch !== undefined) yield* git.apply(tree, patch, { threeWay: true });
						if (Option.isSome(options.extra)) yield* git.apply(tree, options.extra.value, { threeWay: true });
						return Option.none<ReadonlyArray<string>>();
					}).pipe(
						inCheckout,
						Effect.catchTags({
							ApplyConflictError: (error) => Effect.succeed(Option.some(error.paths)),
							PatchDoesNotApplyError: (error) => Effect.succeed(Option.some(error.paths)),
						}),
						Effect.mapError(inTree("apply")),
					);
					if (Option.isSome(conflicts)) return { _tag: "Conflict", paths: conflicts.value } satisfies RebuildResult;

					const staged = yield* git
						.stagedChanges(tree, { relative: true, renames: false })
						.pipe(inCheckout, Effect.mapError(inTree("staged")));
					const carried = staged.filter((path) => !isGenerated(path, writable));
					// The working edits are the whole change then, and nothing else says that they still hold all of it.
					const missing =
						options.withEntry === false && carried.length > 0
							? yield* Effect.gen(function* () {
									const files = yield* filesOf(tree, yield* plumb(tree, ["write-tree"]));
									const from = yield* filesOf(tree, base);
									return yield* missingFrom(
										tree,
										pushed,
										(path) => files.get(path),
										from,
										(path) => isGenerated(path, writable),
										entry.replaced,
									);
								}).pipe(inCheckout, Effect.mapError(inTree("compare")))
							: [];
					const removed = missing.map(({ path }) => path);
					if (removed.length > 0 && options.mayRemove !== true) {
						return { _tag: "Incomplete", paths: removed } satisfies RebuildResult;
					}
					const bundles = writable.filter((root) => carried.some((path) => underRoots(path, [root])));
					const stop = (result: RebuildResult) => Effect.succeed({ result });
					const made = yield* commitTree(
						{
							checkout: job.checkout,
							set: job.set,
							signing: job.signing,
							followed: job.followed,
							edits: { bundles, paths: carried },
						},
						tree,
						options.title === undefined ? message : retitled(message, options.title),
						options.signTimeoutMillis,
					).pipe(
						Effect.map((commit) => ({ commit })),
						Effect.catchTags({
							SubmitInvalid: (error) => stop({ _tag: "Invalid", verdict: error.verdict }),
							SubmitSigningTimeout: () => stop({ _tag: "SigningUnavailable" }),
							SigningFailedError: () => stop({ _tag: "SigningUnavailable" }),
							SubmitNothing: () => stop({ _tag: "Nothing" }),
							SubmitOutsideRoots: () =>
								Effect.fail(
									refusal(job, REFUSAL.outsideRoots, "the rebuilt change reaches outside the bundles okfit may write"),
								),
						}),
					);
					if ("result" in made) return made.result;

					if (options.beforePush !== undefined) yield* options.beforePush(made.commit);
					const lease = yield* leasePush(job, entry, pushed, tree, base, made.commit);
					if (lease._tag !== "Pushed") return lease;
					// The branch moved: a failing re-request must not turn that into a failure the record cannot explain.
					const autoMerge =
						job.policy.merge === "auto-squash"
							? yield* pulls.setAutoMerge(lease.info, "squash").pipe(
									Effect.as(true),
									Effect.orElseSucceed(() => false),
								)
							: false;
					return { _tag: "Pushed", pushedCommit: made.commit, autoMerge, removed };
				}),
		).pipe(Effect.ensuring(dropTracking(job, entry.branch)));
	});
