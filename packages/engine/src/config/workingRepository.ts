import { Walker } from "@effected/walker";
import { Effect, FileSystem, Option, Path } from "effect";
import type { GrantLookup } from "../grants/reference.js";
import { grantsNothing, lookupGrant } from "../grants/reference.js";
import { untrustedLine } from "../render/plainLine.js";
import { withinRoot } from "../validate/repository.js";
import { countsAsUsers, expectedOwner, ownerOf } from "./owner.js";

/**
 * What {@link judgeWorkingRepository} found.
 *
 * - `owner`: the user id every file profile code comes from must be owned by (`undefined` when none could be established,
 *   which holds the code).
 * - `ownerNote`: set when the owner is the working directory's, because the front end asked for that fallback: the words a
 *   finding gives to say the weaker check decided.
 * - `gitRoot`: the real path of the root of the git repository that holds the working directory, when one does.
 * - `held`: why the config's code is not trusted to run, as the words a finding gives; absent when it is.
 * - `heldReason`: which kind of hold that is (`owner`, `outside-repository`, or `repository-marker`: the `.git` is a link or cannot be inspected); present exactly when `held` is.
 * - `foreignOwner`: the hold is a file owned by another user, which a `--foreign-owner` grant could lift (as against an owner
 *   that could not be established).
 * - `grant`: what the user's grants say about the root the judgement keys on (the repository root, else the real working
 *   directory); a grant of a foreign owner, or the front end's override, is how a file owned by that user counts as the user's.
 *
 * @internal
 */
export interface WorkingRepositoryJudgement {
	readonly owner: number | undefined;
	readonly ownerNote?: string;
	readonly gitRoot: string | undefined;
	readonly held: string | undefined;
	readonly heldReason?: "owner" | "outside-repository" | "repository-marker";
	readonly foreignOwner?: boolean;
	readonly grant: GrantLookup;
}

/** What a finding says when the owner of the working directory stood in for the user. */
const WORKING_DIRECTORY_OWNER_NOTE =
	"the user was taken to be the owner of the working directory, because the platform reports no user id";

/**
 * The config files a resolution's working-repository judgement covers: every project-tier config file it loaded, the
 * project file and its local overlay. The one list both the resolver (which judges them) and `okfit trust` (which plans
 * the ownership the later run will judge) take, so the plan cannot cover fewer files than the run checks.
 *
 * @internal
 */
export const judgedConfigFiles = (sources: ReadonlyArray<{ readonly path: string }>): ReadonlyArray<string> =>
	sources.map((source) => source.path);

/**
 * The nearest directory at or above `real` that holds a `.git` entry, `undefined` when none does. Git is not run.
 *
 * @internal
 */
export const repositoryAbove = (real: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const top = (yield* Walker.ascendToMarker(real, [".git"])).at(-1) ?? real;
		return (yield* fs.exists(path.join(top, ".git"))) ? top : undefined;
	});

/**
 * Whether the config files `files` may run profile code for the user standing in `cwd`: every one lies inside the git
 * repository that holds the working directory (the repository root or below, where the root is the nearest directory at or
 * above `cwd` that holds a `.git`, a directory or the file a linked worktree and a submodule have) or, when no repository
 * holds `cwd`, in `cwd` itself; and the `.git` taken as the root (else the working directory) and each config file are
 * owned by the current user. The `.git` is judged as the entry it is (`lstat`): a real directory, or the file a linked
 * worktree and a submodule have, and not a link.
 *
 * @remarks
 * Decided by real paths, so a link neither lets a config outside the repository pass for one inside it nor hides that a
 * working directory is inside one. The walk asks the file system for `.git` entries (the kit's `Walker.ascendToMarker`) and
 * never runs git, so it costs no spawn and reads no repository configuration. Ownership stands where git's own
 * `safe.directory` check does: a `.git` or a config another user planted in a shared directory is no root and no config of
 * the user's. The current user is the id a front end provides ({@link ProcessOwner}). A front end with no id to give may ask
 * for the owner of the real working directory instead, a weaker check that still refuses a config another user wrote
 * beside a directory the user owns, and the judgement says so (`ownerNote`); one that provides nothing holds the code.
 * Anything that cannot be resolved or inspected fails closed. The checks run in this order, the first that applies deciding:
 * the owner is not known, the `.git` is a link, a config lies outside the repository, then the ownership of the `.git` (or
 * the working directory) and of each config file; a config outside the repository is therefore never told as an ownership hold.
 *
 * @internal
 */
export const judgeWorkingRepository = (
	cwd: string,
	files: ReadonlyArray<string>,
): Effect.Effect<WorkingRepositoryJudgement, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const here = yield* fs.realPath(cwd);
		const { uid: owner, source } = yield* expectedOwner(here);
		const ownerNote = source === "working-directory" ? WORKING_DIRECTORY_OWNER_NOTE : undefined;
		const root = yield* repositoryAbove(here);
		const top = root ?? here;
		const repository = root !== undefined;
		// The grant is keyed on the repository root, else on the real working directory: one lookup decides who may own the files.
		const grant = yield* lookupGrant(root ?? here);
		const accepts = (uid: number | undefined): boolean => countsAsUsers(uid, owner, grant);
		const held = (
			why: string,
			reason: "owner" | "outside-repository" | "repository-marker" = "owner",
			foreign = false,
		): WorkingRepositoryJudgement => ({
			owner,
			...(ownerNote === undefined ? {} : { ownerNote }),
			gitRoot: root,
			held: why,
			heldReason: reason,
			...(foreign ? { foreignOwner: true } : {}),
			grant,
		});
		// A hold for ownership says when the working directory's owner stood in for the user: the weaker check decided.
		const heldForOwner = (why: string) => held(ownerNote === undefined ? why : `${why} (${ownerNote})`, "owner", true);
		if (owner === undefined && grant.state !== "environment") {
			return held(
				source === "unknown"
					? "the process owner is not known (the front end provided none), so no file is trusted to name profile code"
					: "okfit could not establish which user owns the working directory",
			);
		}
		let markerOwner: number | undefined;
		if (repository) {
			// The marker itself, not what it points at: a link planted as `.git` would otherwise borrow the owner of any
			// directory the user owns. A real directory, or the file a linked worktree and a submodule have, owned by the user.
			const marker = yield* fs.lstat(path.join(top, ".git")).pipe(Effect.option);
			if (Option.isNone(marker) || (marker.value.type !== "Directory" && marker.value.type !== "File")) {
				return held(
					"the git repository marker (.git) of the working repository is a link or cannot be inspected, so it is not trusted as a repository root",
					"repository-marker",
				);
			}
			markerOwner = Option.getOrUndefined(marker.value.uid);
		}
		// Where a config lies is judged before who owns what: a config above the repository is no grant's to lift, so it must not
		// be told as an ownership hold that `okfit trust --foreign-owner` would seem to remedy.
		for (const file of files) {
			const directory = yield* fs.realPath(path.dirname(file));
			if (repository ? !withinRoot(top, directory, path) : directory !== here) {
				return held(
					repository
						? "the project's config lies outside the git repository that holds the working directory (okfit runs profile code only from a config inside it)"
						: "the project's config lies outside the working directory and no git repository holds the working directory (okfit runs profile code only from a config inside the repository that holds the working directory, or in the working directory itself)",
					"outside-repository",
				);
			}
		}
		if (repository) {
			if (!accepts(markerOwner)) {
				return heldForOwner(
					"the git repository marker (.git) of the working repository is owned by another user, so it is not trusted as a repository root",
				);
			}
		} else if (!accepts(yield* ownerOf(here))) {
			return heldForOwner("the working directory is owned by another user and no git repository holds it");
		}
		for (const file of files) {
			if (!accepts(yield* ownerOf(yield* fs.realPath(file)))) {
				return heldForOwner(
					`${untrustedLine(path.basename(file))} is owned by another user, so it is not trusted to name profile code`,
				);
			}
		}
		return { owner, ...(ownerNote === undefined ? {} : { ownerNote }), gitRoot: root, held: undefined, grant };
	}).pipe(
		Effect.orElseSucceed(
			(): WorkingRepositoryJudgement => ({
				owner: undefined,
				gitRoot: undefined,
				held: "the working directory or the project's config could not be resolved",
				heldReason: "owner",
				grant: grantsNothing(cwd),
			}),
		),
	);

/**
 * The root of the git repository a bundle at `real` (its real path) lies in when that is not the working repository
 * `workingRepository`: a clone below it that the consumer's repository ignores, or a submodule no `[checkouts]` table
 * declares. `undefined` when the bundle's nearest `.git` is the working repository's or there is none.
 *
 * @remarks
 * Naming a directory as a bundle is not trust in the repository it lies in: that repository's content (its profile's code
 * included) is another author's, which is why a declared checkout needs `trusted = true`. Found by the same file system
 * walk as {@link judgeWorkingRepository}; a path that cannot be inspected answers as nested (fail closed).
 *
 * @internal
 */
export const nestedRepositoryOf = (
	real: string,
	workingRepository: string | undefined,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem | Path.Path> =>
	repositoryAbove(real).pipe(
		Effect.map((top) => (top === workingRepository ? undefined : top)),
		Effect.orElseSucceed(() => real),
	);
