import { Git } from "@effected/git";
import type { GitHubError, Repo } from "@effected/github";
import { PullRequest } from "@effected/github";
import { Data, Effect, FileSystem, Option, Path } from "effect";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import { escapesRoot } from "../confinement.js";
import type { CheckoutEdits } from "./edits.js";
import {
	bundleRootsOf,
	collectEdits,
	isGenerated,
	underRoots,
	inCheckout as untrusted,
	withReplayTree,
} from "./edits.js";
import type { SubmitPolicy } from "./policy.js";
import { branchFor, matchesNeedsApproval } from "./policy.js";
import type { Signing } from "./signing.js";
import type { TreeVerdict } from "./verifyTree.js";
import { verifyTree } from "./verifyTree.js";

/**
 * The local branch a writable checkout sits on after a submit: `origin/<followed>` plus one local commit per
 * in-flight pull request.
 *
 * @internal
 */
export const LOCAL_BRANCH = "okf/local";

/**
 * The prefix of the temporary local branch a replay builds on; it never outlives the replay.
 *
 * @internal
 */
export const REPLAY_PREFIX = "okfit-submit/";

/**
 * The edited tree has errors in a bundle it touches.
 *
 * @internal
 */
export class SubmitInvalid extends Data.TaggedError("SubmitInvalid")<{ readonly verdict: TreeVerdict }> {}

/**
 * The replayed tree changes nothing but generated files: the followed branch already holds the edits (an earlier
 * submit merged while the checkout kept them as working changes). Nothing is committed or pushed.
 *
 * @internal
 */
export class SubmitNothing extends Data.TaggedError("SubmitNothing")<{
	/** The followed branch that already holds the edits. */
	readonly branch: string;
	/** The carried paths whose edits it holds: still working changes in the checkout. */
	readonly paths: ReadonlyArray<string>;
}> {}

/**
 * The replayed tree would change a path outside every bundle root the consumer may write, stage a link that leaves its
 * bundle, or stage a gitlink. A second wall behind the collection: nothing is committed or pushed.
 *
 * @internal
 */
export class SubmitOutsideRoots extends Data.TaggedError("SubmitOutsideRoots")<{
	readonly paths: ReadonlyArray<string>;
}> {
	override get message(): string {
		return `the replayed change would touch ${this.paths.join(", ")}, outside the bundles okfit may write; nothing was pushed`;
	}
}

/**
 * The signing program did not answer within the time a settle gives it: nothing was committed.
 *
 * @internal
 */
export class SubmitSigningTimeout extends Data.TaggedError("SubmitSigningTimeout")<{
	readonly timeoutMillis: number;
}> {}

/**
 * What the commit step reads of a job: the checkout and set that say which paths may change, the signing choice, the
 * followed branch and the carried paths with the bundle roots they touch. A {@link Publish} is one; settle's rebuild
 * builds the same shape from an in-flight entry.
 *
 * @internal
 */
export interface CommitJob {
	readonly checkout: CheckoutEntry;
	readonly set: Pick<BundleSet, "bundles">;
	readonly signing: Signing;
	readonly followed: string;
	readonly edits: Pick<CheckoutEdits, "bundles" | "paths">;
}

/** Every pathspec a path list gives git matches only that path: a file named `beta/*.md` is not a glob. */
const literal = Git.withRunOptions({ env: { GIT_LITERAL_PATHSPECS: "1" } });

/**
 * What one submit carries, resolved by the preflight.
 *
 * @internal
 */
export interface Publish {
	readonly checkout: CheckoutEntry;
	/** The checkout's directory, as the set placed it. */
	readonly dir: string;
	/** The checkout's `origin` URL as written: every fetch and push names it. */
	readonly url: string;
	readonly edits: CheckoutEdits;
	/** The set the edits were collected against: its bundle roots say which files are generated. */
	readonly set: Pick<BundleSet, "bundles">;
	/** The bytes of each of `edits.paths` when the edits were collected, `undefined` for a path that was no file. */
	readonly bytes: ReadonlyArray<Uint8Array | undefined>;
	readonly policy: SubmitPolicy;
	readonly signing: Signing;
	readonly followed: string;
	readonly topic: string;
	readonly title: string;
	readonly body: Option.Option<string>;
	/** The consumer repository the `Okfit-Consumer` trailer names: only a public one; none writes no trailer. */
	readonly consumer: Option.Option<string>;
}

const commitMessage = (job: Publish): string =>
	[
		job.title,
		...Option.toArray(job.body).filter((text) => text.trim() !== ""),
		[`Okfit-Topic: ${job.topic}`, ...Option.toArray(job.consumer).map((repo) => `Okfit-Consumer: ${repo}`)].join("\n"),
	].join("\n\n");

/**
 * A commit message under a new title: its first paragraph replaced, the body and the trailer block kept. A blank title
 * changes nothing. A message of one paragraph is kept whole under the title, since that paragraph may be the trailers.
 *
 * @internal
 */
export const retitled = (message: string, title: string): string => {
	if (title.trim() === "") return message;
	const at = message.indexOf("\n\n");
	return at === -1 ? `${title}\n\n${message}` : `${title}${message.slice(at)}`;
};

const localMessage = (job: Publish, branch: string): string =>
	`okfit: in flight on ${branch}: ${job.title}\n\nOkfit-Topic: ${job.topic}\nOkfit-Branch: ${branch}`;

/** The checkout with its followed branch pinned, so a replay never follows `okf/local` itself. */
const pinned = (job: Publish): CheckoutEntry => ({ ...job.checkout, branch: Option.some(job.followed) });

/**
 * Regenerate and validate the replayed tree, stage everything and commit it, signed per the preflight. Returns the
 * commit. What is staged, read with rename detection off, must lie under the writable bundle roots, hold no gitlink and
 * no link that leaves its bundle ({@link SubmitOutsideRoots} otherwise), and change something besides generated files
 * ({@link SubmitNothing} otherwise). `message` is the commit message. With `signTimeoutMillis` and a signed job, a
 * signing program that has not answered by then fails {@link SubmitSigningTimeout} and commits nothing.
 *
 * @internal
 */
export const commitTree = (job: CommitJob, tree: string, message: string, signTimeoutMillis?: number) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const verdict = yield* verifyTree(tree, job.edits.bundles);
		if (verdict.blocking.length > 0) return yield* new SubmitInvalid({ verdict });
		const git = yield* Git;
		yield* git.add(tree, ["."]).pipe(untrusted);
		const writable = bundleRootsOf(job.checkout, job.set, { writable: true });
		const staged = yield* git.stagedChanges(tree, { relative: true, renames: false }).pipe(untrusted);
		const lexical = staged.filter((path) => !underRoots(path, writable));
		// Physically too: what the index holds at each staged path (a deletion holds nothing), by mode.
		const entries =
			lexical.length > 0 || staged.length === 0
				? []
				: yield* git.lsFiles(tree, { pathspec: staged }).pipe(literal, untrusted);
		const physical = yield* Effect.filter(entries, (entry) =>
			entry.mode === "160000"
				? Effect.succeed(true)
				: entry.mode === "120000"
					? Effect.suspend(() => {
							const root = writable.find((candidate) => underRoots(entry.path, [candidate])) ?? "";
							return escapesRoot(path.join(tree, root), root === "" ? entry.path : entry.path.slice(root.length + 1));
						})
					: Effect.succeed(false),
		);
		const outside = [...lexical, ...physical.map((entry) => entry.path)];
		if (outside.length > 0) return yield* new SubmitOutsideRoots({ paths: outside });
		if (staged.every((path) => isGenerated(path, writable))) {
			return yield* new SubmitNothing({ branch: job.followed, paths: job.edits.paths });
		}
		const commit = git.commit(tree, message, { sign: job.signing.sign });
		const run = (job.signing.sign ? Git.withRunOptions(commit, { config: job.signing.config }) : commit).pipe(
			untrusted,
		);
		yield* signTimeoutMillis !== undefined && job.signing.sign
			? run.pipe(
					Effect.timeoutOrElse({
						duration: signTimeoutMillis,
						orElse: () => Effect.fail(new SubmitSigningTimeout({ timeoutMillis: signTimeoutMillis })),
					}),
				)
			: run;
		return yield* git.revParse(tree, "HEAD").pipe(untrusted);
	});

/** Every tree entry at `ref` but the generated files, as `mode oid path` lines. */
const contentOf = (tree: string, ref: string, roots: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const entries = yield* git.lsTree(tree, ref);
		return entries
			.filter((entry) => !isGenerated(entry.path, roots))
			.map((entry) => `${entry.mode} ${entry.oid} ${entry.path}`)
			.sort()
			.join("\n");
	});

/**
 * Whether a submit may put its change behind the remote branch `name`: no pull request ever had it as head, or one is
 * open.
 */
const openOrNever = (name: string): Effect.Effect<boolean, GitHubError, PullRequest | Repo> =>
	Effect.gen(function* () {
		const pulls = yield* (yield* PullRequest).list({ head: name, state: "all" });
		return pulls.length === 0 || pulls.some((pull) => pull.state === "open");
	});

/**
 * The first remote branch of this topic (`okf/<topic>`, `okf/<topic>-2`, ...) whose content, generated files aside,
 * is exactly what `tree` committed: an earlier submit that pushed and stopped before its pull request was opened, or
 * one whose pull request is still open. A branch whose pull requests are all closed or merged is skipped: someone
 * ended that request on purpose, and reopening its branch would undo that. GitHub is asked only about a branch whose
 * content matches, and an answer it cannot give fails the submit.
 */
const reusable = (job: Publish, tree: string, taken: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const base = job.policy.branchPattern.split("{topic}").join(job.topic);
		// The topic's own branch first, then its numbered siblings in order: the names `branchFor` hands out.
		const rank = (name: string): number =>
			name === base
				? 1
				: name.startsWith(`${base}-`) && /^\d+$/.test(name.slice(base.length + 1))
					? Number(name.slice(base.length + 1))
					: 0;
		const candidates = taken.filter((name) => rank(name) > 0).sort((a, b) => rank(a) - rank(b));
		const roots = bundleRootsOf(job.checkout, job.set);
		const ours = yield* contentOf(tree, "HEAD", roots);
		for (const name of candidates) {
			yield* git.fetch(tree, { remote: job.url, ref: `refs/heads/${name}`, recurseSubmodules: false });
			const tip = yield* git.revParse(tree, "FETCH_HEAD");
			if ((yield* contentOf(tree, tip, roots)) === ours && (yield* openOrNever(name))) {
				return Option.some({ branch: name, tip });
			}
		}
		return Option.none<{ readonly branch: string; readonly tip: string }>();
	}).pipe(untrusted);

/**
 * The pull-request flow from the replay on: build the branch in a temporary worktree at `origin/<followed>`, push it
 * (or reuse a remote branch of the topic that already holds exactly this change and whose pull request is open or was
 * never opened), open or update its pull request with auto-merge per `[contribute] merge`. Off `okf/local` it also
 * builds, unsigned in the worktree, the local commit {@link moveCheckout} later puts the checkout on. The checkout
 * itself is not touched.
 *
 * @internal
 */
export const publishPullRequest = (job: Publish, onLocal: boolean) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const pulls = yield* PullRequest;
		const heads = yield* git.lsRemote(job.dir, job.url, { heads: true }).pipe(untrusted);
		const taken = heads.map((entry) => entry.ref.replace(/^refs\/heads\//, ""));

		const built = yield* withReplayTree(pinned(job), job.edits, `${REPLAY_PREFIX}${job.topic}`, (tree) =>
			Effect.gen(function* () {
				const approval = matchesNeedsApproval(job.edits.paths, job.policy.needsApproval);
				const head = yield* commitTree(job, tree, commitMessage(job));
				const reuse = yield* reusable(job, tree, taken);
				const branch = Option.isSome(reuse)
					? reuse.value.branch
					: branchFor(job.policy.branchPattern, job.topic, new Set(taken));
				// Submit never pushes to a remote branch that exists: a reused one already holds this change.
				if (Option.isNone(reuse)) {
					yield* git.push(tree, { remote: job.url, refspec: `HEAD:refs/heads/${branch}` }).pipe(untrusted);
				}
				// Off okf/local, the checkout's local commit is this tree on origin/<followed>, unsigned, made here so the
				// checkout's own files are only touched once the pull request is open.
				const local = onLocal
					? Option.none<string>()
					: Option.some(
							yield* Effect.gen(function* () {
								yield* git.reset(tree, { mode: "soft", ref: "HEAD~1" });
								yield* git.commit(tree, localMessage(job, branch), { sign: false });
								return yield* git.revParse(tree, "HEAD");
							}).pipe(untrusted),
						);
				return {
					branch,
					pushed: Option.isSome(reuse) ? reuse.value.tip : head,
					waitingOnApproval: approval.length > 0,
					local,
				};
			}),
		);

		const { pullRequest } = yield* pulls.upsert({
			title: job.title,
			head: built.branch,
			base: job.followed,
			...Option.match(job.body, { onNone: () => ({}), onSome: (body) => ({ body }) }),
		});
		if (job.policy.merge === "auto-squash") yield* pulls.setAutoMerge(pullRequest, "squash");
		return { ...built, pullRequest };
	});

/**
 * Whether the checkout still holds exactly what was collected: the same `HEAD`, the same edited paths (generated
 * files aside) and the same bytes in each. Anything else, an edit made while the submit ran included, means the
 * checkout must not be moved.
 *
 * @internal
 */
const stillCollected = (job: Publish) =>
	Effect.gen(function* () {
		const git = yield* Git;
		if ((yield* git.revParse(job.dir, "HEAD").pipe(untrusted)) !== job.edits.head) return false;
		const now = yield* collectEdits(job.checkout, job.set);
		if (now.paths.join("\n") !== job.edits.paths.join("\n")) return false;
		if (now.notCarried.join("\n") !== job.edits.notCarried.join("\n")) return false;
		return sameBytes(job.bytes, yield* snapshotEdits(job.dir, job.edits.paths));
	});

/**
 * What {@link wouldLose} measures a move by: the checkout's directory, the `HEAD` it moves from, the paths the move's
 * caller carries over it (exempt at the path itself) and the checkout-relative roots of its writable bundles.
 *
 * @internal
 */
export interface MoveCheck {
	readonly dir: string;
	readonly head: string;
	readonly carried: ReadonlyArray<string>;
	readonly writable: ReadonlyArray<string>;
}

/** A submit's move, as {@link wouldLose} measures it: the paths it collected are what it carries. */
const moveOf = (job: Publish): MoveCheck => ({
	dir: job.dir,
	head: job.edits.head,
	carried: job.edits.paths,
	writable: bundleRootsOf(job.checkout, job.set, { writable: true }),
});

/**
 * What moving the checkout's work tree from `HEAD` to `target` (a forced checkout, a hard reset) would destroy that the
 * submit did not carry: `lost`, empty when the move is safe. What the move would overwrite is the kit's
 * `Git.wouldOverwrite`, asked of the filesystem rather than predicted from names (so its own folding applies); this
 * only decides which of its entries the submit may overwrite. Carried paths and generated files of a writable bundle
 * are exempt at the path itself (the target holds the one and regenerates the other), never at their parents; a
 * generated file whose local content the move replaces is named in `regenerated`.
 *
 * @remarks
 * A tracked change (staged or not) to any other path is lost, since the move resets it. At a path the move writes, an
 * entry the target does not track under that kind (untracked, ignored, a fold of another name, a directory where a
 * file goes or the reverse, a link) is lost unless the path is exempt. A directory above a written path that is a file
 * or link, or that `HEAD` does not track and holds the user's own files, is lost for a path that is not exempt; a
 * parent that is not a directory at all is lost for every path. What cannot be looked at is lost too.
 *
 * @internal
 */
export const wouldLose = (move: MoveCheck, target: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const { dir, writable } = move;
		const carried = new Set(move.carried);
		const exempt = (rel: string) => carried.has(rel) || isGenerated(rel, writable);
		const generated = (rel: string) => !carried.has(rel) && isGenerated(rel, writable);
		const [entries, before, after] = yield* Effect.all([
			git.wouldOverwrite(dir, target),
			git.lsTree(dir, move.head),
			git.lsTree(dir, target),
		]).pipe(untrusted);
		const head = new Map(before.map((entry) => [entry.path, `${entry.mode} ${entry.oid}`]));
		const next = new Map(after.map((entry) => [entry.path, `${entry.mode} ${entry.oid}`]));
		const written = [...new Set([...head.keys(), ...next.keys()])].filter((rel) => head.get(rel) !== next.get(rel));
		const lost = new Set<string>();
		const regenerated = new Set<string>();

		for (const entry of entries) {
			const rel = entry.path;
			const under = written.filter((path) => path.startsWith(`${rel}/`));
			if (entry.reason === "modified" || entry.reason === "submodule-modified") {
				if (generated(rel)) regenerated.add(rel);
				else if (!carried.has(rel)) lost.add(rel);
			} else if (under.length > 0) {
				// A directory the move needs: one that is no directory at all (or cannot be read) blocks every path under it;
				// one that is a real directory `HEAD` does not track blocks only the paths that are not exempt.
				const notDirectory = entry.reason !== "untracked-parent" && entry.reason !== "ignored-parent";
				if (notDirectory || under.some((path) => !exempt(path))) lost.add(rel);
			} else if (!carried.has(rel)) {
				// A path the move writes (or removes): a generated file it replaces is no loss (sync owns it) but never silent.
				if (entry.reason !== "unreadable" && generated(rel)) regenerated.add(rel);
				else lost.add(rel);
			}
		}
		return { lost: [...lost].sort(), regenerated: [...regenerated].sort() };
	});

/**
 * Leave the checkout seeing its own change, when it still holds exactly what was submitted ({@link stillCollected}):
 * onto `okf/local` at the local commit built in the worktree, or, already there, the edits recorded as one more local
 * commit. Unsigned, with hooks off and literal pathspecs. `moved` is none when the checkout changed, or when the
 * move onto `okf/local` could change a path the submit did not carry (named in `keptBy`,
 * {@link wouldLose}), and it was left as it is.
 *
 * @internal
 */
export const moveCheckout = (job: Publish, branch: string, local: Option.Option<string>) =>
	Effect.gen(function* () {
		const left = (keptBy: ReadonlyArray<string>) => ({
			moved: Option.none<string>(),
			keptBy,
			overwrittenGenerated: [] as ReadonlyArray<string>,
		});
		if (!(yield* stillCollected(job))) return left([]);
		const git = yield* Git;
		if (Option.isSome(local)) {
			const { lost, regenerated } = yield* wouldLose(moveOf(job), local.value);
			if (lost.length > 0) return left(lost);
			yield* git.checkout(job.dir, local.value, { force: true, branch: LOCAL_BRANCH }).pipe(untrusted);
			return { moved: Option.some(local.value), keptBy: [], overwrittenGenerated: regenerated };
		}
		yield* git.add(job.dir, job.edits.paths).pipe(literal, untrusted);
		yield* git.commit(job.dir, localMessage(job, branch), { sign: false }).pipe(untrusted);
		return {
			moved: Option.some(yield* git.revParse(job.dir, "HEAD").pipe(untrusted)),
			keptBy: [],
			overwrittenGenerated: [],
		};
	});

/** How many times a push that lost a race to the followed branch is rebuilt and tried again. */
const PUSH_RETRIES = 3;

/**
 * The bytes of each path under `dir`, `undefined` for a path that is not a file there.
 *
 * @internal
 */
export const snapshotEdits = (dir: string, paths: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		return yield* Effect.forEach(paths, (rel) =>
			fs.readFile(path.join(dir, rel)).pipe(Effect.orElseSucceed(() => undefined)),
		);
	});

/**
 * Whether two {@link snapshotEdits} answers hold the same bytes path for path.
 *
 * @internal
 */
export const sameBytes = (
	a: ReadonlyArray<Uint8Array | undefined>,
	b: ReadonlyArray<Uint8Array | undefined>,
): boolean =>
	a.length === b.length &&
	a.every((left, index) => {
		const right = b[index];
		return left === undefined || right === undefined
			? left === right
			: left.length === right.length && left.every((byte, at) => byte === right[at]);
	});

/**
 * The push flow from the replay on: build, commit and push to the followed branch itself, rebuilding on a fresh
 * `origin/<followed>` when the push loses a race (up to {@link PUSH_RETRIES} more times; still losing fails with the
 * `NonFastForwardError`). The checkout then fast-forwards to the pushed commit only when it still holds exactly the
 * edits that were submitted ({@link stillCollected}), on the followed branch (or detached) and behind the pushed
 * commit, and the reset can change no path the submit did not carry ({@link wouldLose}, named in `keptBy`);
 * otherwise it is left as it is.
 *
 * @internal
 */
export const publishPush = (job: Publish) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const pushed = yield* withReplayTree(pinned(job), job.edits, `${REPLAY_PREFIX}${job.topic}`, (tree) =>
			Effect.gen(function* () {
				const head = yield* commitTree(job, tree, commitMessage(job));
				yield* git.push(tree, { remote: job.url, refspec: `HEAD:refs/heads/${job.followed}` }).pipe(untrusted);
				return head;
			}),
		).pipe(Effect.retry({ times: PUSH_RETRIES, while: (error) => error._tag === "NonFastForwardError" }));

		const { moved, keptBy, overwrittenGenerated } = yield* Effect.gen(function* () {
			const left = (keptBy: ReadonlyArray<string>) => ({
				moved: false,
				keptBy,
				overwrittenGenerated: [] as ReadonlyArray<string>,
			});
			if (!(yield* stillCollected(job))) return left([]);
			const branch = yield* git.currentBranch(job.dir).pipe(untrusted);
			if (Option.isSome(branch) && branch.value !== job.followed) return left([]);
			const base = yield* git.mergeBaseOption(job.dir, job.edits.head, pushed).pipe(untrusted);
			if (Option.getOrUndefined(base) !== job.edits.head) return left([]);
			const { lost, regenerated } = yield* wouldLose(moveOf(job), pushed);
			if (lost.length > 0) return left(lost);
			yield* git.reset(job.dir, { mode: "hard", ref: pushed }).pipe(untrusted);
			return { moved: true, keptBy: [], overwrittenGenerated: regenerated };
		});
		return { pushed, moved, keptBy, overwrittenGenerated };
	});
