import { Walker } from "@effected/walker";
import { Effect, FileSystem, Path } from "effect";
import { untrustedLine } from "../render/plainLine.js";
import { withinRoot } from "../validate/repository.js";
import { expectedOwner, ownerOf } from "./owner.js";

/**
 * What {@link judgeWorkingRepository} found.
 *
 * - `owner`: the user id every file profile code comes from must be owned by (`undefined` when none could be established,
 *   which holds the code).
 * - `repository`: the real path of the root of the git repository that holds the working directory, when one does.
 * - `held`: why the config's code is not trusted to run, as the words a finding gives; absent when it is.
 *
 * @internal
 */
export interface WorkingRepositoryJudgement {
	readonly owner: number | undefined;
	readonly repository: string | undefined;
	readonly held: string | undefined;
}

/**
 * Whether the config files `files` may run profile code for the user standing in `cwd`: every one lies inside the git
 * repository that holds the working directory (the repository root or below, where the root is the nearest directory at or
 * above `cwd` that holds a `.git`, a directory or the file a linked worktree and a submodule have) or, when no repository
 * holds `cwd`, in `cwd` itself; and the `.git` taken as the root (else the working directory) and each config file are
 * owned by the current user.
 *
 * @remarks
 * Decided by real paths, so a link neither lets a config outside the repository pass for one inside it nor hides that a
 * working directory is inside one. The walk asks the file system for `.git` entries (the kit's `Walker.ascendToMarker`) and
 * never runs git, so it costs no spawn and reads no repository configuration. Ownership stands where git's own
 * `safe.directory` check does: a `.git` or a config another user planted in a shared directory is no root and no config of
 * the user's. The current user is the id a front end provides ({@link ProcessOwner}), else the owner of the real working
 * directory, which is a weaker check that still refuses a config another user wrote beside a directory the user owns.
 * Anything that cannot be resolved or inspected fails closed.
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
		const owner = yield* expectedOwner(here);
		const chain = yield* Walker.ascendToMarker(here, [".git"]);
		const top = chain.at(-1) ?? here;
		const repository = yield* fs.exists(path.join(top, ".git"));
		const root = repository ? top : undefined;
		const held = (why: string): WorkingRepositoryJudgement => ({ owner, repository: root, held: why });
		if (owner === undefined) return held("okfit could not establish which user owns the working directory");
		if (repository) {
			if ((yield* ownerOf(path.join(top, ".git"))) !== owner) {
				return held(
					"the git repository marker (.git) of the working repository is owned by another user, so it is not trusted as a repository root",
				);
			}
		} else if ((yield* ownerOf(here)) !== owner) {
			return held("the working directory is owned by another user and no git repository holds it");
		}
		for (const file of files) {
			const directory = yield* fs.realPath(path.dirname(file));
			if (repository ? !withinRoot(top, directory, path) : directory !== here) {
				return held(
					repository
						? "the project's config lies outside the git repository that holds the working directory (okfit runs profile code only from a config inside it)"
						: "the project's config lies outside the working directory and no git repository holds the working directory (okfit runs profile code only from a config inside the repository that holds the working directory, or in the working directory itself)",
				);
			}
			if ((yield* ownerOf(yield* fs.realPath(file))) !== owner) {
				return held(
					`${untrustedLine(path.basename(file))} is owned by another user, so it is not trusted to name profile code`,
				);
			}
		}
		return { owner, repository: root, held: undefined };
	}).pipe(
		Effect.orElseSucceed(
			(): WorkingRepositoryJudgement => ({
				owner: undefined,
				repository: undefined,
				held: "the working directory or the project's config could not be resolved",
			}),
		),
	);
