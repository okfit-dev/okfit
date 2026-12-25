import { join } from "node:path";
import type { AtomicFileWriteError } from "@effected/files";
import { AtomicFile } from "@effected/files";
import type { CheckoutExpectation, WorktreeEntry } from "@effected/git";
import { Git, GitPatch, GitRef } from "@effected/git";
import { scanConflictMarkers } from "@effected/git/conflict-marker";
import type { Effect as EffectType, Path, PlatformError } from "effect";
import { Data, Effect, RegExp as EffectRegExp, FileSystem, Option, Schema } from "effect";
import { isAbsence } from "../config/boundary.js";
import { MountGitError } from "../mounts/plumbing.js";
import type { At } from "../submit/blobs.js";
import { OBJECT_ID, bundleRootsOf, failWith, inCheckout, isGenerated, printable, withTreeAt } from "../submit/edits.js";
import type { CarriedEdits, ConflictedPath, InFlightEntry, InFlightRecordError } from "../submit/inflight.js";
import { clearLeftoverTrees, holdsOnlyOkfits, isTempTree } from "../submit/leftoverTrees.js";
import { withCheckoutLock } from "../submit/lock.js";
import { isTopic } from "../submit/policy.js";
import { LOCAL_BRANCH, sameBytes, wouldLose } from "../submit/publish.js";
import { pin, setAside, unpin } from "./carried.js";
import type { SettleJob } from "./change.js";
import { REFUSAL, assertAllowed, commitPatch, detachedTree, entryPatch, refusal, validateEntry } from "./change.js";
import { cleanTip, comesBack, inFlightCommits, isUnamended, shownCommits } from "./trust.js";

/**
 * One dropped change: its commits (object ids) in the order to try, and where its patch goes, which must be
 * {@link dropPatchPathFor} of the entry (named from `entry.localCommit`).
 *
 * @internal
 */
export interface DropPlan {
	readonly entry: InFlightEntry;
	readonly patchPath: string;
	readonly sources: ReadonlyArray<string>;
}

/**
 * A saved patch: its name relative to the git directory, and the commit it was read from.
 *
 * @internal
 */
export interface SavedDrop {
	readonly name: string;
	readonly commit: string;
}

/**
 * What a checkout is rebuilt into: the entries that stay in flight as local commits, the one entry carried back as
 * working changes with conflict markers allowed (Resolve), and the one taken out and saved as a patch (Withdraw).
 *
 * @internal
 */
export interface CheckoutPlan {
	/** Become local commits on the base, in `submittedAt` order. */
	readonly keep: ReadonlyArray<InFlightEntry>;
	/** Applied as working changes, markers allowed. */
	readonly marked: Option.Option<InFlightEntry>;
	/** Saved to `patchPath` (which must be {@link patchPathFor} of the entry) and left out of the new state. */
	readonly withdraw: Option.Option<{ readonly entry: InFlightEntry; readonly patchPath: string }>;
	/** Every local commit okfit recorded for this checkout, the landed or withdrawn entry's included. */
	readonly recorded: ReadonlyArray<string>;
	/**
	 * The recorded local commit (an object id) a refusal over a commit okfit did not record may offer to put `okf/local`
	 * back to. It is offered only when that leaves no such commit there.
	 */
	readonly restore?: string;
	/**
	 * The kept entries that have a local commit, when a rerun after it left the checkout would make no move that brings
	 * it back (a drop does not): a refusal that says to delete the branch holding one then also says how it comes back.
	 */
	readonly waiting?: ReadonlyArray<{ readonly shown: string; readonly entry: InFlightEntry }>;
	/** The commits in `drops` whose entry is gone: once out of the checkout, no rerun saves their change. */
	readonly orphans?: ReadonlyArray<string>;
	/**
	 * Entries being forgotten (`settle --drop`): each saved as {@link saveDropped} saves it (`entry.localCommit` must be
	 * an object id) and left out of the new state. Unlike `withdraw`, a dropped entry's own names are not vetted: it may
	 * be one that fails `validateEntry`, which is why it is dropped.
	 */
	readonly drops?: ReadonlyArray<DropPlan>;
	/**
	 * Records the local commits the side tree made (object ids) before the switch, as the record's `built`: a run that
	 * stops after the switch then leaves `HEAD` holding only commits okfit recorded. A failure stops the move before
	 * anything in the checkout changes.
	 */
	readonly recordBuilt?: (commits: ReadonlyArray<string>) => EffectType.Effect<void, InFlightRecordError>;
	/**
	 * Lists, before the switch, every path about to be applied again, each with a baseline no lower than the marker
	 * lines its content holds of its own: a run that stops after markers were written then leaves the file listed. A
	 * failure stops the move before anything in the checkout changes.
	 */
	readonly listConflicts?: (paths: ReadonlyArray<ConflictedPath>) => EffectType.Effect<void, InFlightRecordError>;
	/**
	 * Records the commit the working edits were set aside as, before the switch, and again as `switched` when the
	 * switch failed half way or cannot be told from the commits alone; none when nothing moved. When given, the edits are
	 * set aside; the caller clears it once the move is recorded.
	 */
	readonly recordCarried?: (carried: CarriedEdits | undefined) => EffectType.Effect<void, InFlightRecordError>;
}

/**
 * What the rebuilt checkout holds.
 *
 * @internal
 */
export interface CheckoutResult {
	/** The local commit each carried `keep` entry now has. */
	readonly localCommits: ReadonlyArray<{ readonly topic: string; readonly commit: string }>;
	/**
	 * Checkout-relative paths now holding conflict markers settle's three-way apply wrote: git reported them
	 * conflicted, the apply changed their bytes and they hold marker lines. Their patch stays saved.
	 */
	readonly conflicted: ReadonlyArray<string>;
	/**
	 * Each of `conflicted` with its baseline, the marker lines the file holds of its own: what it held just before the
	 * first apply that conflicted there, plus what the version applied then adds, up to the most any version holds, and
	 * always at least two below what the file holds right after that apply (or 0): one conflict is settle's. A later
	 * version, which git does not apply to a conflicted file, adds nothing. The ledger keeps the lower baseline of a
	 * path listed already. Sorted by path.
	 */
	readonly baselines: ReadonlyArray<ConflictedPath>;
	/** Topics of `keep` entries that did not apply on the base: not committed (the caller sends them to Resolve). */
	readonly notCarried: ReadonlyArray<string>;
	/**
	 * Generated files (`index.md`, `log.md` of a writable bundle) whose working edits were not carried: the switch put
	 * the new tree's version there, which `okfit sync` regenerates. The same meaning as `moveCheckout`'s field.
	 */
	readonly overwrittenGenerated: ReadonlyArray<string>;
	/** Returned to the followed branch, `okf/local` deleted. */
	readonly onFollowed: boolean;
	/**
	 * Patch files this run wrote and kept under the git directory, relative to it: the withdraw patch, and the backup
	 * when a patch in it stayed saved.
	 */
	readonly saved: ReadonlyArray<string>;
	/**
	 * Paths whose edit okfit could not confirm is fully in the working tree; the saved patch holds it. A clean merge
	 * with an upstream change to the same file is reported here although the edit usually landed, and so is every path
	 * of the marked entry that is not `conflicted` (its patch always stays saved). A path is never in both lists: one in
	 * `conflicted` is not repeated here, though another saved patch (a later edit to it) may hold an edit too.
	 */
	readonly unapplied: ReadonlyArray<string>;
	/**
	 * The withdrawn entry's patch, relative to the git directory: a taken name gets a `-<n>` suffix, unless the file there
	 * holds this very patch already.
	 */
	readonly withdrawn: Option.Option<string>;
	/** Each dropped entry's patch as written, in `plan.drops` order; `undefined` where no commit of it could be read. */
	readonly dropped: ReadonlyArray<SavedDrop | undefined>;
	/**
	 * Backups earlier runs left under the git directory (`okfit-settle/unsubmitted-*.patch`), relative to it: reported,
	 * never removed and never applied again.
	 */
	readonly leftover: ReadonlyArray<string>;
}

/**
 * The checkout's new state could not be built, or the checkout changed while it was: nothing in the checkout was
 * touched. The message is okfit's own, with no absolute checkout path.
 *
 * @internal
 */
export class CheckoutNotBuilt extends Data.TaggedError("CheckoutNotBuilt")<{ readonly message: string }> {}

/**
 * What a read of the backups needs.
 *
 * @internal
 */
export type BackupJob = Pick<SettleJob, "checkout" | "dir" | "gitDir">;

/** The directory under the git directory where settle saves patches. */
const SETTLE_DIR = "okfit-settle";

/** The temporary branch the side tree is built on; it never outlives the build. */
const SIDE_BRANCH = "okfit-settle/checkout";

/**
 * Where a withdrawn entry's change is saved: `<gitDir>/okfit-settle/<topic>-<pr>.patch`. A topic that is not a topic
 * (a hostile record) never reaches the name: it reads `unnamed`, so the path stays inside the directory.
 *
 * @internal
 */
export const patchPathFor = (gitDir: string, entry: InFlightEntry): string => {
	const topic = isTopic(entry.topic) ? entry.topic : "unnamed";
	const pr = Option.filter(entry.pr, (n) => Number.isSafeInteger(n) && n > 0);
	return join(gitDir, SETTLE_DIR, `${topic}${Option.match(pr, { onNone: () => "", onSome: (n) => `-${n}` })}.patch`);
};

/**
 * Where a dropped entry's change is saved: {@link patchPathFor} when its topic is a topic, else
 * `<gitDir>/okfit-settle/_dropped-<local commit>.patch`, a shape no topic can spell (a topic holds only `[a-z0-9-]`;
 * a commit that is not an object id never reaches it). A name already taken gets a `-<n>` suffix when it is
 * written, unless the file there holds the same patch already.
 *
 * @internal
 */
export const dropPatchPathFor = (gitDir: string, entry: InFlightEntry): string =>
	isTopic(entry.topic)
		? patchPathFor(gitDir, entry)
		: join(gitDir, SETTLE_DIR, `_dropped-${OBJECT_ID.test(entry.localCommit) ? entry.localCommit : "unnamed"}.patch`);

/** The message of a local commit settle rebuilds: okfit's own text, from the vetted topic and branch only. */
const localMessage = (entry: InFlightEntry): string =>
	`okfit: in flight on ${entry.branch}\n\nOkfit-Topic: ${entry.topic}\nOkfit-Branch: ${entry.branch}`;

/** Exactly what {@link localMessage} writes: the title and the trailer name the same branch. */
const LOCAL_MESSAGE = /^okfit: in flight on (.+)\n\nOkfit-Topic: .+\nOkfit-Branch: \1\n*$/;

/**
 * Whether a commit's raw text reads as one {@link buildSide} made and nobody rewrote: {@link localMessage}'s exact
 * message, on a commit that was not amended ({@link isUnamended}).
 */
const readsAsBuilt = (text: string): boolean => {
	const split = text.indexOf("\n\n");
	return split !== -1 && LOCAL_MESSAGE.test(text.slice(split + 2)) && isUnamended(text);
};

/** The working changes settle carries over the switch, read once. */
interface Snapshot {
	readonly head: string;
	/** Every working change but nested repositories and generated files, sorted. */
	readonly carried: ReadonlyArray<string>;
	/**
	 * Each carried path, in `carried` order: what the work tree held there (read first), then its patch against `head`
	 * (read after, so it is never older than what the last read compares).
	 */
	readonly items: ReadonlyArray<{ readonly rel: string; readonly held: Held; readonly patch: Uint8Array }>;
	/**
	 * What the switch holds the work tree to: each carried path with the blob id and mode `git add` would record for what
	 * was read there (nothing expected where it was absent), and each changed generated file with its id. A path that was
	 * a directory or unreadable is left out: the kit then carries it, or refuses when the move would write it.
	 */
	readonly expected: ReadonlyArray<CheckoutExpectation>;
	/** The paths `head` tracks. */
	readonly tracked: ReadonlySet<string>;
	/** The paths the index holds: a staged new file or a rename target is one, though `head` does not track it. */
	readonly indexed: ReadonlySet<string>;
	/** Every path `workingChanges` listed, as read. */
	readonly changed: ReadonlyArray<string>;
	/** The index's entries as one string, compared again before the switch. */
	readonly index: string;
}

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
	const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
};

/**
 * How many lines of `text` open or close a conflict: the `ours` and `theirs` marker lines of the kit's
 * `scanConflictMarkers` (the `=======` line is also a Markdown heading underline, so it is not counted).
 *
 * @internal
 */
export const markerLines = (text: string): number =>
	scanConflictMarkers(text).filter((marker) => marker.kind === "ours" || marker.kind === "theirs").length;

/** The marker lines a reading holds: a regular file's, decoded leniently; anything else holds none. */
const markersIn = (held: Held | undefined): number =>
	held?._tag === "File" ? markerLines(new TextDecoder().decode(held.bytes)) : 0;

/** What the checkout holds at a path, never through a link. @internal */
export type Held =
	| { readonly _tag: "File"; readonly bytes: Uint8Array; readonly executable: boolean }
	| { readonly _tag: "Link"; readonly target: string }
	| { readonly _tag: "Absent" }
	| { readonly _tag: "Other" };

const ABSENT: Held = { _tag: "Absent" };
const OTHER: Held = { _tag: "Other" };

/**
 * What the checkout holds at `rel`, never through a link: a regular file's bytes and executable bit, a link's target,
 * `Absent` for nothing there, or `Other` (a directory, a read that failed). A file whose kind or mode changed between
 * its `lstat` and its read (a link swapped in, say) is `Other`: the bytes may be another file's.
 */
export const holding = (job: Pick<BackupJob, "dir">, rel: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const file = join(job.dir, rel);
		const info = yield* fs.lstat(file).pipe(
			Effect.map(Option.some),
			Effect.catchIf(isAbsence, () => Effect.succeed(Option.none<FileSystem.File.Info>())),
		);
		if (Option.isNone(info)) return ABSENT;
		if (info.value.type === "SymbolicLink") return { _tag: "Link", target: yield* fs.readLink(file) } satisfies Held;
		if (info.value.type !== "File") return OTHER;
		const bytes = yield* fs.readFile(file);
		const after = yield* fs.lstat(file);
		if (after.type !== "File" || after.mode !== info.value.mode) return OTHER;
		return { _tag: "File", bytes, executable: (info.value.mode & 0o111) !== 0 } satisfies Held;
	}).pipe(Effect.orElseSucceed((): Held => OTHER));

/**
 * Whether two readings are the same: the same bytes and executable bit, the same link target, or both absent. Two
 * `Other` readings count as the same, since nothing tells them apart.
 */
export const sameHeld = (a: Held, b: Held): boolean => {
	if (a._tag === "File" && b._tag === "File") return a.executable === b.executable && sameBytes([a.bytes], [b.bytes]);
	if (a._tag === "Link" && b._tag === "Link") return a.target === b.target;
	return a._tag === b._tag;
};

/** Whether a path holds exactly `expected`: {@link sameHeld}, but an `Other` reading shows nothing. */
const holdsExactly = (now: Held, expected: Held): boolean => expected._tag !== "Other" && sameHeld(now, expected);

/** Whether a save failed because the confinement refused it (a link, or a file where a directory goes). */
const refusedByConfinement = (error: AtomicFileWriteError | PlatformError.PlatformError): boolean => {
	return error._tag === "AtomicFileWriteError" ? error.isConfinementRefusal : AtomicFile.isConfinementRefusal(error);
};

/** A save's failure as okfit's own text: why, never the path. */
const saveFailed = (what: string) => (error: AtomicFileWriteError | PlatformError.PlatformError) =>
	new CheckoutNotBuilt({
		message: refusedByConfinement(error)
			? `${what} could not be saved: the git directory's okfit-settle, or an entry in it, is a symbolic link or not a directory`
			: `${what} could not be saved under the git directory's okfit-settle`,
	});

/**
 * A worktree only a killed run can have left: one at a temporary path of okfit's, detached or on settle's own side
 * branch. On any other branch it is not taken: a replay's own `okfit-submit/` branch, when it holds no commit, has only
 * that tree to prove it is okfit's, so the two go together or not at all (`clearReplayLeftovers`); and okfit puts a tree
 * on no other branch, so a person switched it there and its files are theirs.
 */
const isLeftoverTree = (tree: WorktreeEntry): boolean =>
	(isTempTree(tree.path, "okfit-submit-") || isTempTree(tree.path, "okfit-settle-")) &&
	(tree.branch === undefined || tree.branch === `refs/heads/${SIDE_BRANCH}`);

/** Removes `dir` when it is a real, empty directory: a run that saved nothing leaves no `okfit-settle/` behind. */
const removeIfEmpty = (dir: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		if ((yield* fs.lstat(dir)).type !== "Directory") return;
		if ((yield* fs.readDirectory(dir)).length === 0) yield* fs.remove(dir);
	}).pipe(Effect.ignore);

type Failure = CheckoutNotBuilt | MountGitError;

/** A failure before the switch: a refusal of the checkout's config stays one, anything else is `CheckoutNotBuilt`. */
const notBuilt =
	(job: SettleJob, operation: string, tree = "") =>
	(cause: { readonly message: string }): Failure => {
		const error = cause instanceof MountGitError ? cause : failWith(job.checkout, job.dir, tree, operation)(cause);
		return error.operation === "untrusted-config"
			? error
			: new CheckoutNotBuilt({ message: `${operation}: ${printable(error.message)}` });
	};

const stop = (message: string) => Effect.fail(new CheckoutNotBuilt({ message }));

const settleDirOf = (job: BackupJob): string => join(job.gitDir, SETTLE_DIR);

/** `file` under the git directory's `okfit-settle/`, as `CheckoutResult.saved` names it. */
const savedName = (job: BackupJob, file: string): string => `${SETTLE_DIR}/${file.slice(settleDirOf(job).length + 1)}`;

const PATCH_SUFFIX = ".patch";

/** A patch path without its `.patch`: what {@link saveFresh} names from. Every caller passes a `.patch` path. */
const stemOf = (file: string): string => file.slice(0, -PATCH_SUFFIX.length);

/** How many names {@link freshName} mints for one stem. */
const FRESH_MAX = 99;

/** The `n`th name for a patch `stem` under `okfit-settle/`: `<stem>.patch`, then `<stem>-<n>.patch` from 2 on. */
const freshName = (stem: string, n: number): string => `${stem}${n === 1 ? "" : `-${n}`}${PATCH_SUFFIX}`;

/** Exactly the suffixes {@link freshName} adds (n from 1 to {@link FRESH_MAX}), as a pattern. */
const FRESH_SUFFIX = `(?:-(?:[2-9]|[1-9][0-9]))?${EffectRegExp.escape(PATCH_SUFFIX)}`;

/**
 * Writes `bytes` to `<stem>.patch` under `okfit-settle/`, or, when that name is taken, to the first free
 * {@link freshName} of `stem`: nothing there is ever overwritten. A name is taken when anything is there, a link
 * included (`lstat`). Answers the file written; `CheckoutNotBuilt` when all 99 are taken or the save fails. The kit has
 * no exclusive create, so the free name is checked and then written; the caller holds the checkout's lock.
 *
 * With `reuse`, a taken name whose file already holds exactly `bytes` ({@link holdsBytes}) is answered and nothing is
 * written. Only for a patch okfit never removes: a caller that later deletes its own backup must not be given another's.
 */
const saveFresh = (job: BackupJob, stem: string, bytes: Uint8Array, what: string, reuse = false) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const taken = (candidate: string) =>
			fs.lstat(candidate).pipe(
				Effect.as(true),
				Effect.catchIf(isAbsence, () => Effect.succeed(false)),
			);
		for (let n = 1; n <= FRESH_MAX; n++) {
			const candidate = freshName(stem, n);
			if (!(yield* taken(candidate))) {
				yield* save(job, candidate, bytes);
				return Option.some(candidate);
			}
			if (reuse && (yield* holdsBytes(job, candidate, bytes))) return Option.some(candidate);
		}
		return Option.none<string>();
	}).pipe(
		Effect.mapError(saveFailed(what)),
		Effect.flatMap(
			Option.match({
				onNone: () => stop(`the git directory's okfit-settle already holds 99 saved patches of the name ${what} takes`),
				onSome: Effect.succeed,
			}),
		),
	);

/** Whether `file` is a regular file of exactly `bytes`. Never read through a link; one that cannot be read is not. */
const holdsBytes = (job: BackupJob, file: string, bytes: Uint8Array) =>
	AtomicFile.readBytes(file, { maxBytes: bytes.length, confineTo: job.gitDir }).pipe(
		Effect.map((held) => !held.truncated && sameBytes([held.bytes], [bytes])),
		Effect.orElseSucceed(() => false),
	);

/** Writes `bytes` to `file`, its parents made, both confined to the git directory: never through a link. */
const save = (job: BackupJob, file: string, bytes: Uint8Array) =>
	AtomicFile.makeParents(file, { confineTo: job.gitDir }).pipe(
		Effect.andThen(AtomicFile.write(file, bytes, { confineTo: job.gitDir })),
	);

/**
 * Step 1, the refusals (`MountGitError`) before anything else runs: the allow-list, the base and followed branch, every
 * plan entry and recorded commit, and the withdraw patch's place.
 */
const refuseUnsafe = (job: SettleJob, plan: CheckoutPlan) =>
	Effect.gen(function* () {
		yield* assertAllowed(job);
		if (!OBJECT_ID.test(job.base)) return yield* refusal(job, REFUSAL.invalidEntry, "the base is not an object id");
		if (!GitRef.isBranchName(job.followed)) {
			return yield* refusal(job, REFUSAL.invalidEntry, "the followed branch is not a valid branch name");
		}
		const withdraw = Option.getOrUndefined(plan.withdraw);
		const marked = Option.getOrUndefined(plan.marked);
		for (const entry of [...plan.keep, ...(marked ? [marked] : []), ...(withdraw ? [withdraw.entry] : [])]) {
			yield* validateEntry(job, entry);
			if (entry.localCommit !== "" && !OBJECT_ID.test(entry.localCommit)) {
				return yield* refusal(job, REFUSAL.invalidCommit, "the in-flight entry's commit is not an object id");
			}
		}
		if (withdraw !== undefined && withdraw.patchPath !== patchPathFor(job.gitDir, withdraw.entry)) {
			return yield* refusal(job, REFUSAL.invalidEntry, "the withdraw patch is not where settle saves patches");
		}
		if (!plan.recorded.every((commit) => OBJECT_ID.test(commit))) {
			return yield* refusal(job, REFUSAL.invalidCommit, "a recorded local commit is not an object id");
		}
		for (const drop of plan.drops ?? []) {
			if (!OBJECT_ID.test(drop.entry.localCommit)) {
				return yield* refusal(job, REFUSAL.invalidCommit, "a dropped entry's commit is not an object id");
			}
			if (drop.patchPath !== dropPatchPathFor(job.gitDir, drop.entry)) {
				return yield* refusal(job, REFUSAL.invalidEntry, "the drop patch is not where settle saves patches");
			}
		}
		return { withdraw, marked };
	});

/**
 * Step 2, the commits the switch would leave behind must all be okfit's: `HEAD` is on `okf/local` or the followed
 * branch, every commit it holds beyond the base is a recorded one, and so is every one `okf/local` holds when `HEAD` is
 * elsewhere. As strict as submit's own check before it moves a checkout. The refusal names the commits, and a way out
 * that leaves none of them where the next run would refuse again, and loses neither a `waiting` entry's commit nor an
 * orphan's change: back to a recorded commit that holds them all, else save the orphans too and let a settle without a
 * drop put the entries' commits back. That settle puts back none while one of them is not okfit's own, so such an entry
 * is to be dropped too.
 *
 * @internal
 */
export const refuseStrays = (
	job: SettleJob,
	{ recorded, restore, waiting = [], orphans = [] }: Pick<CheckoutPlan, "recorded" | "restore" | "waiting" | "orphans">,
) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const known = new Set(recorded);
		/** The commits `tip` holds beyond the base. */
		const beyondBase = (tip: string) => git.revList(job.dir, `${job.base}..${tip}`);
		const unknown = (commits: ReadonlyArray<string>) => commits.filter((commit) => !known.has(commit));
		/**
		 * The refusal for `commits`, what `branch` holds beyond the base (`holder` is how it opens). `clear` takes them all
		 * out of it; what `elsewhere` holds too stays in the checkout. `goBack` offers `restore` whatever `clear` would lose.
		 */
		const refused = (at: {
			readonly holder: string;
			readonly branch: string;
			readonly commits: ReadonlyArray<string>;
			readonly elsewhere: ReadonlyArray<string>;
			readonly clear: string;
			readonly goBack: boolean;
		}) =>
			Effect.gen(function* () {
				const lost = new Set(at.commits.filter((commit) => !at.elsewhere.includes(commit)));
				const staying = waiting
					.filter(({ entry }) => lost.has(entry.localCommit))
					.map(({ shown, entry }) => ({ shown, entry, commit: entry.localCommit }));
				const unsaved = orphans.filter((commit) => lost.has(commit));
				const must = [...staying.map(({ commit }) => commit), ...unsaved];
				const tips = at.goBack || must.length > 0 ? [...(restore === undefined ? [] : [restore]), ...must] : [];
				const back = yield* cleanTip(job.dir, job.base, tips, known, must);
				const found = `${at.holder} holds commits okfit did not record (${shownCommits(unknown(at.commits))}), which moving the checkout would orphan; settle will not move it; save them`;
				if (Option.isSome(back)) {
					return `${found} on a branch of your own first, then put ${at.branch} back to ${back.value.slice(0, 12)} and run settle again`;
				}
				const own =
					unsaved.length === 0
						? ""
						: `, and okfit's own ${unsaved.map((commit) => commit.slice(0, 12)).join(", ")}, whose change is saved nowhere else,`;
				const returning: Array<(typeof staying)[number]> = [];
				const foreign: Array<(typeof staying)[number]> = [];
				for (const item of staying) ((yield* comesBack(job.dir, item.entry)) ? returning : foreign).push(item);
				const dropToo =
					foreign.length === 0
						? ""
						: `; ${at.branch} also holds ${inFlightCommits(foreign)}, which no settle would put back: name ${foreign.length === 1 ? "it" : "them"} with --drop too`;
				const after =
					returning.length === 0 ? "" : `; a settle without --drop then puts back ${inFlightCommits(returning)}`;
				return `${found}${own} on a branch of your own${dropToo}, ${at.clear} and run settle again${unsaved.length === 0 ? "" : ", with no --drop for okfit's own"}${after}`;
			});
		const strays = yield* Effect.gen(function* () {
			const branch = Option.getOrUndefined(yield* git.currentBranch(job.dir));
			if (branch !== LOCAL_BRANCH && branch !== job.followed)
				return "HEAD is on neither okf/local nor the followed branch, which moving the checkout would orphan; settle will not move it";
			const inHead = yield* beyondBase("HEAD");
			if (branch === LOCAL_BRANCH) {
				if (unknown(inHead).length === 0) return undefined;
				return yield* refused({
					holder: "HEAD",
					branch: LOCAL_BRANCH,
					commits: inHead,
					elsewhere: [],
					clear: "switch to the followed branch, delete okf/local",
					goBack: true,
				});
			}
			const local = `refs/heads/${LOCAL_BRANCH}`;
			const inLocal = (yield* git.refExists(job.dir, local)) ? yield* beyondBase(local) : [];
			if (unknown(inHead).length > 0) {
				return yield* refused({
					holder: "HEAD",
					branch: "the followed branch",
					commits: inHead,
					elsewhere: inLocal,
					clear: "put the followed branch back to its origin",
					goBack: false,
				});
			}
			if (unknown(inLocal).length === 0) return undefined;
			return yield* refused({
				holder: LOCAL_BRANCH,
				branch: LOCAL_BRANCH,
				commits: inLocal,
				elsewhere: inHead,
				clear: "delete okf/local",
				goBack: false,
			});
		}).pipe(inCheckout, Effect.mapError(notBuilt(job, "local-commits")));
		if (strays !== undefined) return yield* stop(strays);
	});

/**
 * Refuses when deleting the side branch would lose a commit that is not okfit's to delete: every commit it holds beyond
 * the base must be a recorded one or read as one a killed build made ({@link readsAsBuilt}), which is only a copy of a
 * recorded change. A read that fails refuses too. The branch and any worktree on it are left as they are.
 */
const refuseSideCommits = (job: SettleJob, recorded: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const ref = `refs/heads/${SIDE_BRANCH}`;
		const refused = yield* Effect.gen(function* () {
			if (!(yield* git.refExists(job.dir, ref))) return undefined;
			const known = new Set(recorded);
			const beyond = (yield* git.revList(job.dir, `${job.base}..${ref}`)).filter((commit) => !known.has(commit));
			const unknown = yield* Effect.filter(beyond, (commit) =>
				git
					.readObject(job.dir, commit)
					.pipe(Effect.map((object) => !Option.exists(object, ({ text }) => readsAsBuilt(text)))),
			);
			if (unknown.length === 0) return undefined;
			// Git deletes no branch a worktree stands on, so the way out names it.
			const stood = (yield* git.worktreeList(job.dir)).some((tree) => tree.branch === ref);
			return `the branch ${SIDE_BRANCH} holds commits okfit did not record (${shownCommits(unknown)}); settle will not delete them; save them on a branch of your own, ${stood ? "remove the worktree on it, " : ""}delete ${SIDE_BRANCH} and run settle again`;
		}).pipe(inCheckout, Effect.mapError(notBuilt(job, "side-branch")));
		if (refused !== undefined) return yield* stop(refused);
	});

/** How a backup's name opens: `unsubmitted-[<topic>-]<tip>.patch`, then `unsubmitted-[<topic>-]<tip>-2.patch` and on. */
const BACKUP_PREFIX = "unsubmitted-";

/**
 * The stem of the backup for `tip`, with the topic of the entry a Resolve carries back when it is one:
 * {@link freshName} makes its names.
 */
const backupStem = (tip: string, topic: string | undefined): string =>
	`${BACKUP_PREFIX}${topic !== undefined && isTopic(topic) ? `${topic}-` : ""}${tip}`;

/**
 * Saves the working edits in `paths` as a patch against `head`, named as a backup and saying nothing of a stop: what
 * the caller names in its report. None for no path.
 *
 * @internal
 */
export const saveEdits = (job: SettleJob, head: string, topic: string, paths: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		if (paths.length === 0) return [];
		const git = yield* Git;
		const patch = yield* git
			.workTreePatch(job.dir, head, { include: [...paths] })
			.pipe(inCheckout, Effect.mapError(notBuilt(job, "backup")));
		const file = yield* saveFresh(job, join(settleDirOf(job), backupStem(head, topic)), patch, "the working edits");
		return [savedName(job, file)];
	});

/** The names {@link freshName} makes from a {@link backupStem}, built from the same pieces; group 1 is the topic's text. */
const BACKUP_NAME = new RegExp(
	`^${EffectRegExp.escape(BACKUP_PREFIX)}(?:([a-z0-9-]+)-)?(?:${OBJECT_ID.source.replace(/^\^|\$$/g, "")})${FRESH_SUFFIX}$`,
);

/**
 * The topic in the name of a backup a Resolve left, with or without its `okfit-settle/` directory; none for a backup
 * whose edits belong to no topic okfit knows, one from an older okfit, and any other name.
 *
 * @public
 */
export const backupTopic = (name: string): Option.Option<string> => {
	const file = name.startsWith(`${SETTLE_DIR}/`) ? name.slice(SETTLE_DIR.length + 1) : name;
	return Option.fromNullishOr(BACKUP_NAME.exec(file)?.[1]).pipe(Option.filter(isTopic));
};

/**
 * Backups an earlier run left (it stopped between its switch and its re-apply): every regular file under
 * `okfit-settle/` with a name {@link freshName} makes from a {@link backupStem}, reported and never removed or re-applied. An absent directory
 * is none; a link or a file where it should be is none too, and the save that would need it refuses later. Any other
 * failure to read it is `CheckoutNotBuilt`.
 */
const listLeftovers = (job: BackupJob) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const dir = settleDirOf(job);
		const info = yield* fs.lstat(dir).pipe(
			Effect.map(Option.some),
			Effect.catchIf(isAbsence, () => Effect.succeed(Option.none<FileSystem.File.Info>())),
		);
		if (Option.isNone(info) || info.value.type !== "Directory") return [];
		const names = (yield* fs.readDirectory(dir)).filter((name) => BACKUP_NAME.test(name)).sort();
		// An entry removed between the listing and its lstat is simply not a leftover.
		const files = yield* Effect.filter(names, (name) =>
			fs.lstat(join(dir, name)).pipe(
				Effect.map((entry) => entry.type === "File"),
				Effect.catchIf(isAbsence, () => Effect.succeed(false)),
			),
		);
		return files.map((name) => `${SETTLE_DIR}/${name}`);
	}).pipe(
		Effect.mapError(
			() => new CheckoutNotBuilt({ message: "the git directory's okfit-settle could not be read for earlier backups" }),
		),
	);

/**
 * `HEAD`, the list of working changes and the index (every entry's path, mode, object id and stage): read for the
 * snapshot, and again just before the switch, which refuses when any of them changed. The caller opens the
 * `inCheckout` scope.
 *
 * @internal
 */
export const readStateIn = (job: SettleJob) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const head = yield* git.revParse(job.dir, "HEAD");
		const changed = yield* git.workingChanges(job.dir, { relative: true, renames: false });
		const entries = yield* git.lsFiles(job.dir);
		const index = entries.map((entry) => `${entry.mode} ${entry.oid} ${entry.stage}\t${entry.path}`).join("\0");
		return { head, changed, index, indexed: new Set(entries.map((entry) => entry.path)) };
	});

/**
 * What the kit's conditional checkout holds `rel` to: the blob id `git add` would record for what was read there and
 * its mode, or nothing for an absence. `undefined` for a directory or an unreadable path, which is not named. With
 * `write` the blob goes into the object store too.
 */
const expectationFor = (job: Pick<BackupJob, "dir">, rel: string, held: Held, write = false) =>
	Effect.gen(function* () {
		if (held._tag === "Absent") return { path: rel, oid: Option.none<string>() } satisfies CheckoutExpectation;
		if (held._tag === "Other") return undefined;
		const git = yield* Git;
		const oid = yield* git.hashFile(job.dir, rel, { write }).pipe(Effect.orElseSucceed(() => Option.none<string>()));
		if (Option.isNone(oid)) return undefined;
		const mode = held._tag === "Link" ? "120000" : held.executable ? "100755" : "100644";
		return { path: rel, oid, mode } satisfies CheckoutExpectation;
	});

/**
 * What the checkout holds at `rel` as git would record it, its blob written to the object store: `at` `undefined` for
 * nothing there, and none for a directory or a path that cannot be read.
 *
 * @internal
 */
export const recordable = (job: Pick<BackupJob, "dir">, rel: string, held: Held) =>
	Effect.gen(function* () {
		if (held._tag === "Absent") return Option.some<{ readonly at: At }>({ at: undefined });
		const found = yield* expectationFor(job, rel, held, true);
		const oid = found === undefined ? undefined : Option.getOrUndefined(found.oid);
		if (oid === undefined || found?.mode === undefined) return Option.none<{ readonly at: At }>();
		return Option.some<{ readonly at: At }>({ at: { mode: found.mode, oid } });
	});

/** Whether every carried path still holds what the snapshot read there: its bytes, kind, executable bit or link target. */
const holdsSnapshot = (job: SettleJob, snapshot: Snapshot) =>
	Effect.forEach(snapshot.items, (item) =>
		holding(job, item.rel).pipe(Effect.map((held) => sameHeld(held, item.held))),
	).pipe(Effect.map((same) => same.every(Boolean)));

/**
 * Step 3, the snapshot, read once: every change carried over the switch, what each path holds, then its patch, then
 * the holdings again. The holdings come first, so no patch is older than what the last comparison checks, and the
 * second read refuses a run in which a path changed while its patch was read.
 */
const readSnapshot = (job: SettleJob, writable: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const first = yield* readStateIn(job).pipe(inCheckout, Effect.mapError(notBuilt(job, "snapshot")));
		if (!OBJECT_ID.test(first.head)) return yield* stop("snapshot: the checkout's HEAD is not a commit");
		const carried = first.changed.filter((rel) => !rel.endsWith("/") && !isGenerated(rel, writable)).sort();
		const snapshot = yield* Effect.gen(function* () {
			const tracked = new Set((yield* git.lsTree(job.dir, first.head)).map((entry) => entry.path));
			// What each path holds (bytes, kind, executable bit, link target) is read before any patch, and again after
			// the last one: an edit saved in between is in neither the holding nor, maybe, the patch, so it refuses.
			const reads = yield* Effect.forEach(carried, (rel) =>
				holding(job, rel).pipe(Effect.map((held) => ({ rel, held }))),
			);
			const carriedExpectations = yield* Effect.forEach(reads, ({ rel, held }) => expectationFor(job, rel, held));
			const generatedExpectations = yield* Effect.forEach(
				first.changed.filter((rel) => !rel.endsWith("/") && isGenerated(rel, writable)),
				(rel) =>
					git.hashFile(job.dir, rel).pipe(
						Effect.map((oid): CheckoutExpectation | undefined => ({ path: rel, oid })),
						Effect.orElseSucceed(() => undefined),
					),
			);
			const expected = [...carriedExpectations, ...generatedExpectations].filter(
				(entry): entry is CheckoutExpectation => entry !== undefined,
			);
			const items = yield* Effect.forEach(reads, ({ rel, held }) =>
				git.workTreePatch(job.dir, first.head, { include: [rel] }).pipe(Effect.map((patch) => ({ rel, held, patch }))),
			);
			return { ...first, carried, items, expected, tracked } satisfies Snapshot;
		}).pipe(inCheckout, Effect.mapError(notBuilt(job, "snapshot")));
		if (!(yield* holdsSnapshot(job, snapshot))) {
			return yield* stop("the checkout changed while settle read its edits; nothing moved, run settle again");
		}
		return snapshot;
	});

/**
 * The paths a local commit changes against its first parent, generated files left out: what its patch touches, read
 * from git rather than from the record. Both trees are listed and compared by mode and object id.
 */
const commitPaths = (job: SettleJob, commit: string, writable: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const [after, before] = yield* Effect.all([git.lsTree(job.dir, commit), git.lsTree(job.dir, `${commit}^1`)]);
		const was = new Map(before.map((entry) => [entry.path, `${entry.mode} ${entry.oid}`]));
		const now = new Map(after.map((entry) => [entry.path, `${entry.mode} ${entry.oid}`]));
		return [...new Set([...was.keys(), ...now.keys()])]
			.filter((rel) => was.get(rel) !== now.get(rel) && !isGenerated(rel, writable))
			.sort();
	}).pipe(inCheckout, Effect.mapError(notBuilt(job, "entry-paths")));

/** One entry's change, from the object store with no fetch. */
const patchOf = (job: SettleJob, entry: InFlightEntry) =>
	entryPatch(job, entry, { fetch: false }).pipe(Effect.mapError(notBuilt(job, "entry-patch")));

/** Step 4, the withdrawn entry's change saved where {@link patchPathFor} puts it. */
const saveWithdraw = (job: SettleJob, withdraw: { readonly entry: InFlightEntry; readonly patchPath: string }) =>
	patchOf(job, withdraw.entry).pipe(
		Effect.flatMap((patch) => saveFresh(job, stemOf(withdraw.patchPath), patch, "the withdrawn change", true)),
	);

/** The steps of `commitPatch` that fail when the commit itself cannot be read: the next source is tried. */
const UNREADABLE = new Set<string>(["worktree-add", "entry-patch"]);

/** The patch of the first of `sources` that can be read, and that commit. Any other failure fails. */
const firstReadable = (job: SettleJob, sources: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		for (const commit of sources) {
			if (!OBJECT_ID.test(commit)) continue;
			const patch = yield* commitPatch(job, commit).pipe(
				Effect.map(Option.some),
				Effect.catchIf(
					(error) => UNREADABLE.has(error.operation),
					() => Effect.succeed(Option.none<Uint8Array>()),
				),
			);
			if (Option.isSome(patch)) return Option.some({ commit, patch: patch.value });
		}
		return Option.none<{ readonly commit: string; readonly patch: Uint8Array }>();
	});

/**
 * Saves the first readable of `sources`; none when no commit can be read. A failed save fails.
 *
 * @remarks
 * The checkout's own config must pass the allow-list first. "Cannot be read" is trusted only while the machine can still
 * read a commit: `HEAD` is checked out into a temporary worktree before none is answered, and a failure there (a full
 * disk, say) is `CheckoutNotBuilt`, so the change is not let go.
 *
 * @internal
 */
export const saveDropped = (
	job: SettleJob,
	drop: DropPlan,
): EffectType.Effect<Option.Option<SavedDrop>, Failure, Git | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		yield* assertAllowed(job).pipe(Effect.mapError(notBuilt(job, "entry-patch")));
		const read = yield* firstReadable(job, drop.sources).pipe(Effect.mapError(notBuilt(job, "entry-patch")));
		if (Option.isNone(read)) {
			yield* detachedTree(job, "HEAD").pipe(Effect.scoped, Effect.mapError(notBuilt(job, "entry-patch")));
			return Option.none<SavedDrop>();
		}
		const file = yield* saveFresh(job, stemOf(drop.patchPath), read.value.patch, "the dropped change", true);
		return Option.some<SavedDrop>({ name: savedName(job, file), commit: read.value.commit });
	});

/** Step 4, each dropped entry's change saved by {@link saveDropped}, in order: `undefined` where nothing could be. */
const saveDrops = (job: SettleJob, drops: ReadonlyArray<DropPlan>) =>
	Effect.forEach(drops, (drop) => saveDropped(job, drop).pipe(Effect.map(Option.getOrUndefined)));

/** What the side tree came to: its tip, the local commit of each kept entry, and the topics that did not apply. */
interface Built {
	readonly tip: string;
	readonly localCommits: ReadonlyArray<{ readonly topic: string; readonly commit: string }>;
	readonly notCarried: ReadonlyArray<string>;
}

/**
 * Step 5, the side tree at `job.base` (no fetch): each kept entry with a local commit applied three-way and committed
 * unsigned, in `submittedAt` order; one that does not apply is `notCarried` and the tree goes back to the last commit.
 */
const buildSide = (job: SettleJob, keep: ReadonlyArray<InFlightEntry>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const patches = yield* Effect.forEach(
			[...keep].filter((entry) => entry.localCommit !== "").sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)),
			(entry) => patchOf(job, entry).pipe(Effect.map((patch) => ({ entry, patch }))),
		);
		const pinned = { ...job.checkout, branch: Option.some(job.followed) };
		return yield* withTreeAt(pinned, job.base, SIDE_BRANCH, (tree, base) =>
			Effect.gen(function* () {
				let tip = base;
				const localCommits: Array<{ readonly topic: string; readonly commit: string }> = [];
				const notCarried: Array<string> = [];
				for (const { entry, patch } of patches) {
					const applied = yield* git.apply(tree, patch, { threeWay: true }).pipe(
						Effect.as(true),
						Effect.catchTags({
							ApplyConflictError: () => Effect.succeed(false),
							PatchDoesNotApplyError: () => Effect.succeed(false),
						}),
					);
					if (!applied) {
						yield* git.reset(tree, { mode: "hard", ref: tip });
						notCarried.push(entry.topic);
						continue;
					}
					yield* git.commit(tree, localMessage(entry), { sign: false, allowEmpty: true });
					tip = yield* git.revParse(tree, "HEAD");
					if (!OBJECT_ID.test(tip)) return yield* stop("a local commit's id is not an object id");
					localCommits.push({ topic: entry.topic, commit: tip });
				}
				return { tip, localCommits, notCarried } satisfies Built;
			}).pipe(inCheckout, Effect.mapError(notBuilt(job, "build", tree))),
		).pipe(Effect.mapError(notBuilt(job, "build")));
	});

/**
 * Step 6, the checks on the move itself: it destroys nothing the snapshot does not carry (`wouldLose`), and a move
 * back to the followed branch resets no local commit of its own. Answers the generated files the move replaces and the
 * paths the new tree tracks. Whether the checkout still holds the snapshot is {@link assertUnchanged}'s, later.
 */
const checkBeforeSwitch = (
	job: SettleJob,
	snapshot: Snapshot,
	built: Built,
	onFollowed: boolean,
	writable: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const { lost, regenerated } = yield* wouldLose(
			{ dir: job.dir, head: snapshot.head, carried: snapshot.carried, writable },
			built.tip,
		).pipe(Effect.mapError(notBuilt(job, "would-lose")));
		if (lost.length > 0) {
			return yield* stop(
				`moving the checkout would overwrite ${lost.map(printable).join(", ")}, which settle cannot carry; move or remove ${lost.length === 1 ? "it" : "them"} and run settle again`,
			);
		}
		if (onFollowed) {
			const followedRef = `refs/heads/${job.followed}`;
			const blocked = yield* Effect.gen(function* () {
				if (!(yield* git.refExists(job.dir, followedRef))) return false;
				const tip = yield* git.revParse(job.dir, followedRef);
				const base = yield* git.mergeBaseOption(job.dir, tip, built.tip);
				return Option.getOrUndefined(base) !== tip;
			}).pipe(inCheckout, Effect.mapError(notBuilt(job, "followed-branch")));
			if (blocked) {
				return yield* stop(
					`the local ${printable(job.followed)} branch holds commits the followed branch does not; settle will not reset it`,
				);
			}
		}
		const target: ReadonlySet<string> = new Set(
			(yield* git.lsTree(job.dir, built.tip).pipe(inCheckout, Effect.mapError(notBuilt(job, "ls-tree")))).map(
				(entry) => entry.path,
			),
		);
		return { regenerated, target };
	});

/** What a failed last read adds to its message: the backup written for the move stays where it is. */
const BACKUP_REMAINS = " (a backup of its edits remains under the git directory's okfit-settle)";

/** `error` with {@link BACKUP_REMAINS} added to its message, the same kind of failure. */
const withBackupNote = (error: Failure): Failure =>
	error._tag === "CheckoutNotBuilt"
		? new CheckoutNotBuilt({ message: `${error.message}${BACKUP_REMAINS}` })
		: MountGitError.make({
				checkout: error.checkout,
				operation: error.operation,
				message: `${error.message}${BACKUP_REMAINS}`,
			});

/**
 * The last read before the switch, in the switch's own `inCheckout` scope (so the only spawn between them is the
 * checkout): the checkout must still hold the snapshot (`HEAD`, the list of changes, the index, and each carried
 * path's bytes, kind, executable bit or link target). A
 * change refuses the move and the backup already written is removed (nothing was reset); when that removal fails, or
 * the read itself fails, the backup stays and the message says so.
 */
const assertUnchanged = (job: SettleJob, snapshot: Snapshot, backup: string | undefined) =>
	Effect.gen(function* () {
		const now = yield* readStateIn(job).pipe(
			Effect.mapError(notBuilt(job, "recheck")),
			Effect.mapError((error) => (backup === undefined ? error : withBackupNote(error))),
		);
		const unchanged =
			now.head === snapshot.head &&
			now.changed.join("\n") === snapshot.changed.join("\n") &&
			now.index === snapshot.index &&
			(yield* holdsSnapshot(job, snapshot));
		if (unchanged) return;
		return yield* refuseMove(backup, CHANGED_WHILE_BUILDING);
	});

const CHANGED_WHILE_BUILDING = "the checkout changed while settle built its new state; run settle again";

/** Refuse the move with `message`: nothing was reset, so the backup written for it is removed (or its remaining is said). */
const refuseMove = (backup: string | undefined, message: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const removed =
			backup === undefined ||
			(yield* fs.remove(backup).pipe(
				Effect.as(true),
				Effect.orElseSucceed(() => false),
			));
		return yield* stop(`${message}${removed ? "" : BACKUP_REMAINS}`);
	});

/**
 * One patch in the backup: the marked entry's (applied, never confirmed: it always stays saved) or one carried path's
 * (applied unless the switch left the path in place, and confirmed by what the path must hold afterwards).
 */
interface Part {
	readonly patch: Uint8Array;
	/** The paths the patch touches, read before and after its apply for the labels. */
	readonly paths: ReadonlyArray<string>;
	readonly apply: boolean;
	/** The unsubmitted path it carries; `undefined` for the marked entry's patch, whose commit the record names. */
	readonly carried: string | undefined;
	/** The path and what it must hold for the patch to leave the backup; `undefined`: it never leaves. */
	readonly expected: { readonly rel: string; readonly held: Held } | undefined;
}

/**
 * Every patch the backup holds, in its order: the marked entry's patch first, then each carried path's. A path neither
 * the index nor the new tree holds is left where it is by the switch, and a deleted one the new tree does not hold has
 * nothing to carry: neither is applied, both are still confirmed.
 */
const partsOf = (
	snapshot: Snapshot,
	target: ReadonlySet<string>,
	marked: { readonly patch: Uint8Array; readonly paths: ReadonlyArray<string> } | undefined,
): ReadonlyArray<Part> => [
	...(marked === undefined
		? []
		: [{ patch: marked.patch, paths: marked.paths, apply: true, carried: undefined, expected: undefined }]),
	...snapshot.items.map(({ rel, held, patch }) => {
		// Asked of the index, not of HEAD: the switch removes what the index holds that the new tree does not.
		const leftInPlace = !snapshot.indexed.has(rel) && !target.has(rel);
		const nothing = held._tag === "Absent" && !target.has(rel);
		return {
			patch,
			paths: [rel],
			apply: !(leftInPlace || nothing),
			carried: rel,
			// What could not be read cannot be confirmed, so it keeps its patch.
			expected: held._tag === "Other" ? undefined : { rel, held },
		};
	}),
];

/** The marker lines of each of `paths` that `commit` holds as a regular file; any other path is left out (it holds none). */
const markersAt = (job: SettleJob, commit: string, paths: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const files = new Set(
			(yield* git.lsTree(job.dir, commit)).filter((entry) => entry.mode.startsWith("100")).map((entry) => entry.path),
		);
		const found = new Map<string, number>();
		for (const rel of new Set(paths)) {
			if (!files.has(rel)) continue;
			const text = yield* git.show(job.dir, commit, rel);
			found.set(rel, markerLines(Option.getOrElse(text, () => "")));
		}
		return found;
	}).pipe(inCheckout, Effect.mapError(notBuilt(job, "conflict-baselines")));

/**
 * Every path the re-apply is about to write, with the baseline it is listed under before the switch: the most marker
 * lines the path holds in the new tree or in a version being applied (the working file, the marked commit's), so a
 * document that shows a conflict as an example is not taken for a conflict. Links and very large files are listed too:
 * git can leave either unmerged, and the next run resets such an index only for listed paths. The next submit takes the
 * ones holding no conflict off the list (`unresolvedConflicts`).
 */
const conflictCandidates = (
	job: SettleJob,
	tip: string,
	parts: ReadonlyArray<Part>,
	snapshot: Snapshot,
	markedCommit: string | undefined,
) =>
	Effect.gen(function* () {
		const paths = [...new Set(parts.flatMap((part) => (part.apply ? part.paths : [])))].sort();
		if (paths.length === 0) return [];
		const inTree = yield* markersAt(job, tip, paths);
		const inMarked =
			markedCommit === undefined ? new Map<string, number>() : yield* markersAt(job, markedCommit, paths);
		const held = new Map(snapshot.items.map((item) => [item.rel, markersIn(item.held)]));
		return paths.map(
			(path): ConflictedPath => ({
				path,
				baseline: Math.max(inTree.get(path) ?? 0, inMarked.get(path) ?? 0, held.get(path) ?? 0),
			}),
		);
	});

/**
 * The marker lines one path gains from each part that may write it, and `most`, its listed baseline
 * ({@link conflictCandidates}), which no baseline taken from them goes over.
 */
interface OwnMarkers {
	readonly most: number;
	/** The marked commit's count over its parent's, at least 0. */
	readonly marked: number;
	/** The working file's count over that of `HEAD`, at least 0. */
	readonly carried: number;
}

/**
 * The {@link OwnMarkers} of each of `listed` that some version shows a marker line in. The two parts are kept apart: git
 * applies no later patch to a file an earlier one left conflicted, so a part's lines count only when it is that part
 * that conflicts. Counted for a part that never landed, settle's own markers would pass for its example.
 */
const ownMarkers = (
	job: SettleJob,
	listed: ReadonlyArray<ConflictedPath>,
	snapshot: Snapshot,
	markedCommit: string | undefined,
) =>
	Effect.gen(function* () {
		// No version of the others holds a marker line, so there is nothing to read for them.
		const showing = listed.filter(({ baseline }) => baseline > 0);
		if (showing.length === 0) return new Map<string, OwnMarkers>();
		const paths = showing.map(({ path }) => path);
		const none = new Map<string, number>();
		const inHead = yield* markersAt(job, snapshot.head, paths);
		const inMarked = markedCommit === undefined ? none : yield* markersAt(job, markedCommit, paths);
		const inParent = markedCommit === undefined ? none : yield* markersAt(job, `${markedCommit}^1`, paths);
		const held = new Map(snapshot.items.map((item) => [item.rel, markersIn(item.held)]));
		return new Map(
			showing.map(({ path, baseline }): [string, OwnMarkers] => [
				path,
				{
					most: baseline,
					marked: Math.max(0, (inMarked.get(path) ?? 0) - (inParent.get(path) ?? 0)),
					carried: Math.max(0, (held.get(path) ?? 0) - (inHead.get(path) ?? 0)),
				},
			]),
		);
	});

/**
 * Sets the snapshot's edits aside as a commit, pins it and records it, before anything else of the move is written. Every carried path is in
 * it as git would record it (its deletion, mode or link target included); one that is a directory now counts as deleted,
 * its files being carried under their own names, and one that cannot be read is left out: the switch leaves such a path
 * alone or refuses. Refuses (`CheckoutNotBuilt`) when a file no longer holds what the snapshot read.
 */
const setEditsAside = (
	job: SettleJob,
	snapshot: Snapshot,
	tip: string,
	record: NonNullable<CheckoutPlan["recordCarried"]>,
) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const expected = new Map(snapshot.expected.map((entry) => [entry.path, entry]));
		const edits = new Map<string, At>();
		const commit = yield* Effect.gen(function* () {
			for (const { rel, held } of snapshot.items) {
				if (held._tag === "Other") {
					const kind = yield* fs.lstat(join(job.dir, rel)).pipe(Effect.option);
					if (Option.exists(kind, (info) => info.type === "Directory")) edits.set(rel, undefined);
					continue;
				}
				const found = yield* recordable(job, rel, held);
				const was = expected.get(rel);
				if (was === undefined) continue;
				if (Option.isNone(found) || found.value.at?.oid !== Option.getOrUndefined(was.oid)) {
					return yield* stop(CHANGED_WHILE_BUILDING);
				}
				edits.set(rel, found.value.at);
			}
			const made = yield* setAside(job.dir, snapshot.head, tip, edits);
			if (!OBJECT_ID.test(made)) return yield* stop("set-aside: git answered no commit for the working edits");
			yield* pin(job.dir, made);
			return made;
		}).pipe(
			inCheckout,
			Effect.mapError((error) => (error instanceof CheckoutNotBuilt ? error : notBuilt(job, "set-aside")(error))),
		);
		yield* record({ commit, switched: false }).pipe(Effect.mapError(recordNotWritten));
		return commit;
	}).pipe(Effect.tapError(() => forgetEdits(job, record)));

/** The set-aside edits forgotten, for a move that changed nothing in the checkout. Best effort: a later settle does it. */
const forgetEdits = (job: SettleJob, record: CheckoutPlan["recordCarried"]) =>
	record === undefined ? Effect.void : record(undefined).pipe(Effect.andThen(unpin(job.dir)), Effect.ignore);

/**
 * After a switch that failed: the set-aside edits are forgotten when the checkout is still what the snapshot read, and
 * otherwise stay, marked `switched`, for the next settle to put back. Best effort: unmarked, they stay as well.
 */
const afterFailedSwitch = (
	job: SettleJob,
	snapshot: Snapshot,
	commit: string,
	record: NonNullable<CheckoutPlan["recordCarried"]>,
) =>
	Effect.gen(function* () {
		const now = yield* readStateIn(job).pipe(inCheckout, Effect.option);
		const same =
			Option.exists(
				now,
				({ head, index, changed }) =>
					head === snapshot.head && index === snapshot.index && changed.join("\n") === snapshot.changed.join("\n"),
			) && (yield* holdsSnapshot(job, snapshot));
		if (same) return yield* forgetEdits(job, record);
		yield* record({ commit, switched: true }).pipe(Effect.ignore);
	});

/** A record write before the switch that failed: the move stops there. */
const recordNotWritten = () =>
	new CheckoutNotBuilt({ message: "the in-flight record could not be written before the switch, so nothing moved" });

/** How the first line of a backup opens until {@link finishBackups} takes it off; the carried paths follow, as JSON. */
const STOPPED = "okfit: the move that saved these edits stopped before they were applied again: ";

/** One carried path as that line names it: `oid` null for an absence, no `oid` when its content could not be read. */
const CarriedPath = Schema.Struct({
	path: Schema.String,
	oid: Schema.optionalKey(Schema.NullOr(Schema.String)),
	mode: Schema.optionalKey(Schema.String),
});
type CarriedPath = typeof CarriedPath.Type;
const CarriedPaths = Schema.fromJsonString(Schema.Array(CarriedPath));

const carriedPath = (path: string, held: CheckoutExpectation | undefined): CarriedPath =>
	held === undefined
		? { path }
		: { path, oid: Option.getOrNull(held.oid), ...(held.mode === undefined ? {} : { mode: held.mode }) };

/**
 * A backup of `parts`: while they carry unsubmitted edits, first the line that says its move has not finished, with
 * every such edit, then each patch. `git apply` skips text before the first `diff --git`, so the file still applies as
 * it is. A marked entry's patch alone needs no line: the record still names that commit.
 */
const backupOf = (snapshot: Snapshot, parts: ReadonlyArray<Part>): Uint8Array => {
	const expected = new Map(snapshot.expected.map((entry) => [entry.path, entry]));
	const paths = parts.flatMap(({ carried }) =>
		carried === undefined ? [] : [carriedPath(carried, expected.get(carried))],
	);
	const patches = parts.map((part) => part.patch);
	return concat(
		paths.length === 0 ? patches : [new TextEncoder().encode(`${STOPPED}${JSON.stringify(paths)}\n`), ...patches],
	);
};

/** The first line of a file, decoded without the rest of it. */
const firstLine = (bytes: Uint8Array): string => {
	const end = bytes.indexOf(0x0a);
	return new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end));
};

/**
 * Backups whose move stopped before it applied them again, and whose edits the working tree does not show: names
 * relative to the git directory, as `CheckoutResult.leftover`. Reads only. A file it cannot read or understand is named:
 * a needless notice does no harm, silence would.
 *
 * @remarks
 * Each path's content is compared, not the patch: `git apply --check --reverse` finds a hunk anywhere in the file, so it
 * takes a lost deletion of one of several equal blocks for an applied one. Nothing is remembered between runs, so a
 * path changed since then keeps its backup named until the file is deleted.
 *
 * @internal
 */
export const stoppedBackups = (
	job: BackupJob,
): EffectType.Effect<ReadonlyArray<string>, CheckoutNotBuilt, Git | FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const inTree = (was: CarriedPath) =>
			Effect.gen(function* () {
				const is = carriedPath(was.path, yield* expectationFor(job, was.path, yield* holding(job, was.path)));
				return is.oid !== undefined && is.oid === was.oid && is.mode === was.mode;
			});
		return yield* Effect.filter(yield* listLeftovers(job), (name) =>
			Effect.gen(function* () {
				const line = firstLine(yield* fs.readFile(join(job.gitDir, name)));
				if (!line.startsWith(STOPPED)) return false;
				const paths = yield* Schema.decodeUnknownEffect(CarriedPaths)(line.slice(STOPPED.length));
				return !(yield* Effect.forEach(paths, inTree)).every(Boolean);
			}).pipe(Effect.orElseSucceed(() => true)),
		);
	}).pipe(inCheckout);

/** A backup {@link stoppedFor} answers: its name under the git directory, and the paths whose edit it holds. */
export interface StoppedBackup {
	readonly name: string;
	readonly paths: ReadonlySet<string>;
}

/**
 * The backups a stopped move onto `onto` wrote whose first line names some path and exactly `edited`'s content for
 * every one: the copies of the edits set aside for that move. `paths` are the ones it still has the patch of, whatever its
 * first line says: the user may have changed the file. One that cannot be read is not answered.
 *
 * @internal
 */
export const stoppedFor = (job: BackupJob, onto: string, edited: ReadonlyMap<string, At>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const read = (name: string) =>
			Effect.gen(function* () {
				const bytes = yield* fs.readFile(join(job.gitDir, name));
				const line = firstLine(bytes);
				if (!line.startsWith(STOPPED)) return Option.none<StoppedBackup>();
				const paths = yield* Schema.decodeUnknownEffect(CarriedPaths)(line.slice(STOPPED.length));
				const same = paths.every(({ path, oid, mode }) => {
					const at = edited.get(path);
					return oid === null ? at === undefined : oid === at?.oid && mode === at?.mode;
				});
				if (paths.length === 0 || !same) return Option.none<StoppedBackup>();
				const patches = GitPatch.entries(bytes);
				const holds = ({ path }: CarriedPath) => {
					const at = edited.get(path);
					return patches.some((patch) =>
						at === undefined
							? patch.oldPath === path || (patch.path === path && patch.status === "deleted")
							: patch.path === path && patch.status !== "deleted" && (patch.postimage ?? at.oid) === at.oid,
					);
				};
				return Option.some<StoppedBackup>({
					name,
					paths: new Set(paths.filter(holds).map(({ path }) => path)),
				});
			}).pipe(Effect.orElseSucceed(() => Option.none<StoppedBackup>()));
		const names = (yield* listLeftovers(job)).filter((name) => name.includes(`-${onto}`));
		return (yield* Effect.forEach(names, read)).flatMap((found) => Option.toArray(found));
	});

/**
 * Writes a backup of `edits`, the set-aside edits no other file holds, for a move onto `onto` that stopped: `patch` under
 * the same name and first line as the move's own, so {@link stoppedFor} finds it and a run stopped after it writes no
 * second one.
 *
 * @internal
 */
export const saveStopped = (job: BackupJob, onto: string, edits: ReadonlyMap<string, At>, patch: Uint8Array) =>
	Effect.gen(function* () {
		const paths = [...edits].map(
			([path, at]): CarriedPath => (at === undefined ? { path, oid: null } : { path, oid: at.oid, mode: at.mode }),
		);
		const line = new TextEncoder().encode(`${STOPPED}${JSON.stringify(paths)}\n`);
		const stem = join(settleDirOf(job), backupStem(onto, undefined));
		return savedName(job, yield* saveFresh(job, stem, concat([line, patch]), "the unsubmitted edits"));
	});

/**
 * Takes the first line that says a move stopped off each of `names` (as `CheckoutResult.saved`) that has one: its move
 * is recorded and the file is reported, so {@link stoppedBackups} no longer names it. Until then the line stays, or a run
 * killed in between would leave an edit only the backup holds named by no report. Best effort: a file it cannot rewrite
 * keeps its line, a needless notice. The caller holds the checkout's lock. An update's outcome names no file, so nothing
 * takes the line off its backups: the ones it kept stay named until the working tree shows their edits.
 *
 * @internal
 */
export const finishBackups = (
	gitDir: string,
	names: ReadonlyArray<string>,
): EffectType.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
	Effect.forEach(
		names,
		(name) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const file = join(gitDir, name);
				const bytes = yield* fs.readFile(file);
				const line = firstLine(bytes);
				if (!line.startsWith(STOPPED)) return;
				yield* AtomicFile.write(file, bytes.subarray(bytes.indexOf(0x0a) + 1), { confineTo: gitDir });
			}).pipe(Effect.ignore),
		{ discard: true },
	);

/**
 * The patch files a checkout's report names, under its git directory.
 *
 * @internal
 */
export interface ReportedBackups {
	readonly gitDir: string;
	readonly saved: ReadonlyArray<string>;
}

/**
 * {@link finishBackups} for a whole run, once every checkout's report is made: a run killed while it settles or submits
 * a later checkout prints nothing. Takes each checkout's lock again; one another run holds keeps its lines.
 *
 * @internal
 */
export const finishReported = (
	reported: ReadonlyArray<ReportedBackups>,
): EffectType.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
	Effect.forEach(
		reported.filter(({ saved }) => saved.length > 0),
		({ gitDir, saved }) => withCheckoutLock(gitDir, finishBackups(gitDir, saved)).pipe(Effect.ignore),
		{ discard: true },
	);

/**
 * Step 7, a copy of every part's patch (the marked one and every carried path's, re-applied or not) written before
 * the switch as `okfit-settle/unsubmitted-[<topic>-]<tip>[-n].patch`, so a run that stops after it loses nothing; the
 * topic is the marked entry's, and any other move's backup has none. A name
 * anything holds, a link included (never followed), is passed over. While it carries unsubmitted edits its first line
 * says so ({@link backupOf}).
 */
const writeBackup = (
	job: SettleJob,
	tip: string,
	topic: string | undefined,
	snapshot: Snapshot,
	parts: ReadonlyArray<Part>,
) => saveFresh(job, join(settleDirOf(job), backupStem(tip, topic)), backupOf(snapshot, parts), "the unsubmitted edits");

/**
 * Step 8, the last read and the switch in one `inCheckout` scope: {@link assertUnchanged}, then a conditional checkout (the kit's `checkoutExpecting`) by
 * object id onto `okf/local` or, with nothing left in flight, the followed branch. The scope's discovery runs before
 * the read, so the checkout is the next spawn after it.
 */
const switchTo = (job: SettleJob, snapshot: Snapshot, backup: string | undefined, tip: string, onFollowed: boolean) =>
	Effect.gen(function* () {
		const git = yield* Git;
		yield* Effect.gen(function* () {
			yield* assertUnchanged(job, snapshot, backup);
			// The backup stays on a failed switch, its first line too: when the kit's last step fails, the files are already
			// the new tree's, and only the backup has the edits.
			// The kit compares each named path's blob id inside the one process that rewrites the files, so a write after
			// the read above is refused (nothing moved) instead of overwritten.
			yield* git
				.checkoutExpecting(job.dir, tip, snapshot.expected, { branch: onFollowed ? job.followed : LOCAL_BRANCH })
				.pipe(
					Effect.catchTags({
						CheckoutExpectationError: () => refuseMove(backup, CHANGED_WHILE_BUILDING),
						CheckoutWouldOverwriteError: (error) =>
							refuseMove(
								backup,
								`moving the checkout would overwrite ${printable(error.path)}, which settle cannot carry; move or remove it and run settle again`,
							),
					}),
					Effect.mapError((error) => (error instanceof CheckoutNotBuilt ? error : notBuilt(job, "switch")(error))),
				);
		}).pipe(inCheckout);
		if (onFollowed) {
			// Best effort: the checkout is on the followed branch either way; a left-over okf/local holds nothing new.
			yield* Effect.gen(function* () {
				if (yield* git.refExists(job.dir, `refs/heads/${LOCAL_BRANCH}`)) {
					yield* git.branchDelete(job.dir, LOCAL_BRANCH, { force: true });
				}
			}).pipe(inCheckout, Effect.ignore);
		}
	});

/**
 * Step 9, every part applied three-way after the switch (none fails the result), then one rule for what leaves the
 * backup: a carried path's patch does only when the path now holds exactly the snapshot's bytes and executable bit
 * (or its link target, or nothing, where the snapshot had nothing). Everything else stays saved, whatever git reported, and the marked
 * entry's patch always does. git's report and the bytes are labels only: a path of a saved patch is `conflicted` when
 * git reported it conflicted, the apply changed its bytes and it holds a marker line, and `unapplied` otherwise.
 *
 * `own` is what {@link ownMarkers} answered before the switch: a conflicted path's baseline is the marker lines the file
 * held just before the first apply that conflicted there (the new tree's and those of any part that landed), plus the
 * ones that part adds, up to the path's `most`. It always stays two below what the file holds right after that apply:
 * settle wrote at least one conflict there, so a file nobody has touched since is over its baseline.
 */
const reapplyAll = (job: SettleJob, parts: ReadonlyArray<Part>, own: ReadonlyMap<string, OwnMarkers>) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const outcomes: Array<{
			readonly part: Part;
			readonly conflicted: ReadonlyArray<string>;
			readonly unapplied: ReadonlyArray<string>;
		}> = [];
		const baselineOf = new Map<string, number>();
		for (const part of parts) {
			if (!part.apply) {
				outcomes.push({ part, conflicted: [], unapplied: part.paths });
				continue;
			}
			// Each path read just before the apply, as git checked theirs out (line endings and filters applied).
			const before = new Map<string, Held>();
			for (const rel of part.paths) before.set(rel, yield* holding(job, rel));
			const attempt = yield* git.apply(job.dir, part.patch, { threeWay: true }).pipe(
				inCheckout,
				// Labels only: the paths git conflicted, and every path git named.
				Effect.as({ conflicts: [] as ReadonlyArray<string>, named: [] as ReadonlyArray<string> }),
				Effect.catchTag("ApplyConflictError", (error) =>
					Effect.succeed({ conflicts: error.paths, named: error.paths }),
				),
				Effect.catch((error) =>
					Effect.succeed({
						conflicts: [] as ReadonlyArray<string>,
						named: error._tag === "PatchDoesNotApplyError" ? error.paths : [],
					}),
				),
			);
			const conflicted: Array<string> = [];
			const unapplied: Array<string> = [];
			const left = new Map<string, number>();
			for (const rel of [...new Set([...part.paths, ...attempt.named])]) {
				const was = before.get(rel);
				const now = yield* holding(job, rel);
				const lines = markersIn(now);
				const marked =
					attempt.conflicts.includes(rel) &&
					was !== undefined &&
					was._tag !== "Other" &&
					!sameHeld(was, now) &&
					lines > 0;
				(marked ? conflicted : unapplied).push(rel);
				if (marked) left.set(rel, lines);
			}
			outcomes.push({ part, conflicted, unapplied });
			// The first reading of a conflicted path is the one before settle wrote into it; the change being applied may add
			// marker lines of its own. The ledger keeps the lower baseline of a path that is listed already.
			for (const rel of conflicted) {
				if (baselineOf.has(rel)) continue;
				const was = markersIn(before.get(rel));
				const adds = own.get(rel);
				const added = adds === undefined ? 0 : part.carried === undefined ? adds.marked : adds.carried;
				const counted = Math.max(was, Math.min(adds?.most ?? 0, was + added));
				// The sum counts an example twice when both sides added it, and one the change removed is still in `was`.
				baselineOf.set(rel, Math.max(0, Math.min((left.get(rel) ?? 0) - 2, counted)));
			}
		}
		// The rule, asked once every part has been applied: what the work tree holds now is what the agent keeps.
		const conflicted = new Set<string>();
		const unappliedPaths = new Set<string>();
		const kept: Array<Part> = [];
		for (const outcome of outcomes) {
			const expected = outcome.part.expected;
			if (expected !== undefined && holdsExactly(yield* holding(job, expected.rel), expected.held)) continue;
			kept.push(outcome.part);
			for (const path of outcome.conflicted) conflicted.add(path);
			for (const path of outcome.unapplied) unappliedPaths.add(path);
		}
		// A path is listed once: a conflicted one is not also unapplied, though another saved patch may touch it.
		for (const path of conflicted) unappliedPaths.delete(path);
		const listed = [...conflicted].sort();
		return {
			conflicted: listed,
			baselines: listed.map((path) => ({ path, baseline: baselineOf.get(path) ?? 0 })),
			unappliedPaths: [...unappliedPaths].sort(),
			kept,
		};
	});

/**
 * The backup once the patches are applied: removed when every patch left it under {@link reapplyAll}'s rule, else
 * rewritten to hold exactly the ones that stay. The line that says its move stopped stays too, for their paths: the move
 * is neither recorded nor reported yet ({@link finishBackups}). Answers the file kept, if any. A failure leaves more in
 * it, never less.
 */
const settleBackup = (job: SettleJob, snapshot: Snapshot, backup: string | undefined, kept: ReadonlyArray<Part>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		if (backup === undefined) return undefined;
		if (kept.length === 0) {
			yield* fs.remove(backup).pipe(Effect.ignore);
			return undefined;
		}
		yield* AtomicFile.write(backup, backupOf(snapshot, kept), { confineTo: job.gitDir }).pipe(Effect.ignore);
		return backup;
	});

/** The index back at the new commit: nothing staged and nothing unmerged, the work tree as the applies left it. */
const resetIndex = (job: SettleJob, tip: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		yield* git.reset(job.dir, { mode: "mixed", ref: tip }).pipe(
			inCheckout,
			Effect.mapError((cause) => {
				const error = failWith(job.checkout, job.dir, "", "index-reset")(cause);
				return MountGitError.make({
					checkout: error.checkout,
					operation: error.operation,
					message: printable(error.message),
				});
			}),
		);
	});

/**
 * Rebuilds a checkout after one of its pull requests merged (Land), hit a real conflict (Resolve) or was closed
 * (Withdraw): the new state is built to the side and the checkout switches to it in one step.
 *
 * @remarks
 * In order:
 *
 * 1. Refusals (`MountGitError`), before anything else runs: the checkout's own config must pass the allow-list, every
 *    entry of the plan must pass `validateEntry` with a `localCommit` that is empty or an object id, every `recorded`
 *    commit must be an object id, `job.base` must be an object id, and the withdraw patch path must be
 *    {@link patchPathFor} of its entry. A dropped entry is not vetted by `validateEntry`: its local commit must be an
 *    object id and its patch path {@link dropPatchPathFor} of it.
 * 2. No commit is orphaned: `HEAD` is on `okf/local` or the followed branch, every commit it holds beyond the base is
 *    in `recorded`, and so is every one `okf/local` holds when `HEAD` is elsewhere (`CheckoutNotBuilt` otherwise).
 *    Nor is a commit on the branch `okfit-settle/checkout`: each one beyond the base is in `recorded` or reads as one a
 *    killed build made, else `CheckoutNotBuilt`, with the branch kept.
 *    Then what a killed run left registered is removed (`clearLeftoverTrees`): a worktree at one of okfit's temporary
 *    paths that is detached and holds no person's work, or on `okfit-settle/checkout`, and the branch
 *    `okfit-settle/checkout` step 5 needs, unless a worktree still stands on it (step 5 then refuses). The caller holds
 *    the checkout's lock.
 *    Backups an earlier run left under `okfit-settle/` are listed in `leftover`, never removed or applied again.
 * 3. The snapshot, read once: `HEAD`, every working change (rename detection off) but nested repositories and the
 *    generated files of a writable bundle, and the index's entries; then what each such path holds (bytes, kind,
 *    executable bit or link target, never through a link); then, after those reads, one work-tree patch per path
 *    against `HEAD`; then the holdings again, which must not have changed (`CheckoutNotBuilt` otherwise). A path staged in one version and changed again in the work tree is carried as its work-tree
 *    version; the staged version is not kept.
 * 4. The withdrawn entry's change, read from the object store with no fetch (`entryPatch`), and each dropped
 *    entry's first readable commit (`saveDropped`), written under
 *    `<gitDir>/okfit-settle/` with `AtomicFile` confined to the git directory (a link, or a file where the directory
 *    goes, refuses, and the message says so).
 * 5. In a temporary worktree at `job.base` (no fetch, `withTreeAt`), each `keep` entry with a local commit is applied
 *    three-way and committed unsigned, in `submittedAt` order; one that does not apply is `notCarried` and the tree is
 *    reset to the last commit. A `keep` entry with no local commit has its edits among the working changes already.
 * 6. Before the switch: the move may destroy nothing the snapshot does not carry (`wouldLose`; generated files are
 *    named in `overwrittenGenerated`), and a move back to the followed branch must not reset a local followed branch
 *    holding a commit the base does not.
 * 7. The new local commits recorded (`plan.recordBuilt`, when given), then, when `plan.recordCarried` is given, every
 *    working edit set aside as one commit beside the branches (`setEditsAside`), pinned by a ref and named in the
 *    record: what a later settle puts back when this run stops after the switch. Then every path step 9 applies again listed as
 *    conflicted (`plan.listConflicts`, when given; the caller narrows the list to `baselines` once the move is made),
 *    then a backup of the marked patch and of every
 *    carried path's patch, `okfit-settle/unsubmitted-[<topic>-]<commit>.patch`, the topic the marked entry's
 *    (confined the same way, a taken name passed over): a run that stops after the switch loses nothing.
 * 8. In one `inCheckout` scope, the last read and the switch: the checkout must still hold the snapshot (`HEAD`, the
 *    list of changes, the index, each path's holding), else the move is refused and the backup removed; a read that fails keeps
 *    the backup and says so. Then the kit's conditional checkout of the new commit by object id on `okf/local`, or on
 *    the followed branch when no local commit and no marked entry remain (then `okf/local` is deleted): git compares
 *    every carried path and changed generated file with the blob id and mode the snapshot hashed, inside the one process
 *    that rewrites the files, so a write after the last read is refused (nothing moved, the backup removed), not lost.
 *    What remains, as the kit documents it: a write inside that one process between its `lstat` of a path and its write
 *    of that path (a plain checkout has the same window); a named file deleted after the comparison (the target's
 *    content is written there: the deletion is lost, no content is); a same-size, same-inode write that restores an
 *    older mtime within the second of the file's previous ctime; and an ignored file at a path expected absent. Hooks,
 *    fsmonitor and repository filters never run.
 * 9. The marked entry's patch (none for an entry with no local commit: its edits are working changes already), then
 *    each carried path's patch, applied three-way; a path neither the index nor the new tree holds was left in place
 *    by the switch and is not applied again. One rule decides what leaves the backup: a carried path's patch does only
 *    when the path then holds exactly the snapshot's bytes and executable bit, its link target, or nothing where the
 *    snapshot had nothing. Every other patch stays saved, whatever git reported, and the marked entry's always does (Resolve is a
 *    conflict). The backup is rewritten to exactly the patches that stay, or removed when none does; its first line, which says the move stopped, stays until
 *    the caller has recorded and reported the move (`finishBackups`). Labels only: a
 *    path of a saved patch is `conflicted` when git reported it conflicted, the apply changed its bytes (read just
 *    before and after, as git checked them out) and it holds marker lines, and `unapplied` otherwise. The marked
 *    patch's paths come from its commit, never the record. Last, the index is reset to the new commit.
 *
 * Every failure before step 8 leaves the checkout's files, index, refs (but a killed run's side branch, step 2) and
 * `HEAD` as they were: `CheckoutNotBuilt`
 * (or `MountGitError` for a refusal); the git directory may keep the withdraw patch and the backup. Step 9 never
 * fails the result for a patch; only a failure to reset the index fails it (`MountGitError`), after the switch, with
 * every edit in the work tree or in the backup, whose first line then stays. An `okfit-settle/` the run leaves empty is removed. No network call is made, but
 * for the branch of a withdrawn or marked entry whose pushed commit git no longer has.
 *
 * @internal
 */
export const rebuildCheckout = (
	job: SettleJob,
	plan: CheckoutPlan,
): EffectType.Effect<CheckoutResult, Failure, Git | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		yield* Effect.addFinalizer(() => removeIfEmpty(settleDirOf(job)));
		const writable = bundleRootsOf(job.checkout, job.set, { writable: true });
		const { withdraw, marked } = yield* refuseUnsafe(job, plan);
		yield* refuseStrays(job, plan);
		yield* refuseSideCommits(job, plan.recorded);
		yield* clearLeftoverTrees(
			job.dir,
			isLeftoverTree,
			(head) => holdsOnlyOkfits(job.dir, job.base, new Set(plan.recorded), head),
			SIDE_BRANCH,
		);
		const leftovers = yield* listLeftovers(job);
		const snapshot = yield* readSnapshot(job, writable);
		const markedPatch =
			marked === undefined || marked.localCommit === ""
				? undefined
				: {
						entry: marked,
						patch: yield* patchOf(job, marked),
						paths: yield* commitPaths(job, marked.localCommit, writable),
					};
		const withdrawn = withdraw === undefined ? undefined : yield* saveWithdraw(job, withdraw);
		const dropped = yield* saveDrops(job, plan.drops ?? []);
		const built = yield* buildSide(job, plan.keep);
		const onFollowed = built.localCommits.length === 0 && marked === undefined;
		const { regenerated, target } = yield* checkBeforeSwitch(job, snapshot, built, onFollowed, writable);
		if (plan.recordBuilt !== undefined && built.localCommits.length > 0) {
			yield* plan.recordBuilt(built.localCommits.map(({ commit }) => commit)).pipe(Effect.mapError(recordNotWritten));
		}
		const parts = partsOf(snapshot, target, markedPatch);
		const listed = yield* conflictCandidates(job, built.tip, parts, snapshot, markedPatch?.entry.localCommit);
		const own = yield* ownMarkers(job, listed, snapshot, markedPatch?.entry.localCommit);
		const record = plan.recordCarried;
		const aside = record === undefined ? undefined : yield* setEditsAside(job, snapshot, built.tip, record);
		const backup = yield* Effect.gen(function* () {
			if (plan.listConflicts !== undefined && listed.length > 0) {
				yield* plan.listConflicts(listed).pipe(Effect.mapError(recordNotWritten));
			}
			return parts.length === 0 ? undefined : yield* writeBackup(job, built.tip, marked?.topic, snapshot, parts);
		}).pipe(Effect.tapError(() => forgetEdits(job, record)));
		yield* switchTo(job, snapshot, backup, built.tip, onFollowed).pipe(
			Effect.tapError(() =>
				aside === undefined || record === undefined ? Effect.void : afterFailedSwitch(job, snapshot, aside, record),
			),
		);
		// The two commits tell a switch that was made, unless it was from a commit to that same one.
		if (aside !== undefined && record !== undefined && built.tip === snapshot.head) {
			yield* record({ commit: aside, switched: true }).pipe(Effect.ignore);
		}
		const applied = yield* reapplyAll(job, parts, own);
		const kept = yield* settleBackup(job, snapshot, backup, applied.kept);
		yield* resetIndex(job, built.tip);
		return {
			localCommits: built.localCommits,
			conflicted: applied.conflicted,
			baselines: applied.baselines,
			notCarried: built.notCarried,
			overwrittenGenerated: regenerated,
			onFollowed,
			withdrawn: Option.map(Option.fromNullishOr(withdrawn), (file) => savedName(job, file)),
			dropped,
			saved: [
				...(withdrawn === undefined ? [] : [savedName(job, withdrawn)]),
				...dropped.flatMap((drop) => (drop === undefined ? [] : [drop.name])),
				...(kept === undefined ? [] : [savedName(job, kept)]),
			].sort(),
			unapplied: applied.unappliedPaths,
			leftover: leftovers,
		};
	}).pipe(Effect.scoped);
