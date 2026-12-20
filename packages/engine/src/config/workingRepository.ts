import { Walker } from "@effected/walker";
import { Effect, FileSystem, Path } from "effect";
import { withinRoot } from "../validate/repository.js";

/**
 * Whether every file in `files` lies inside the git repository that holds the working directory `cwd`: in the repository's
 * root or below it, where the root is the nearest directory at or above `cwd` that holds a `.git` (a directory, or the
 * file a linked worktree and a submodule have). When no repository holds `cwd`, only a file in `cwd` itself counts.
 *
 * @remarks
 * Decided by the real path of each file's directory, so a link neither lets a config outside the repository pass for one inside it nor hides that a
 * working directory is inside one. The walk asks the file system for `.git` entries (the kit's `Walker.ascendToMarker`)
 * and never runs git, so it costs no spawn and reads no repository configuration. A path that cannot be resolved is not
 * inside: the answer fails closed. A `.git` planted in a shared ancestor directory counts as a repository root, since
 * ownership is not checked the way git's own `safe.directory` does.
 *
 * @internal
 */
export const insideWorkingRepository = (
	cwd: string,
	files: ReadonlyArray<string>,
): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const here = yield* fs.realPath(cwd);
		const chain = yield* Walker.ascendToMarker(here, [".git"]);
		const top = chain.at(-1) ?? here;
		const repository = yield* fs.exists(path.join(top, ".git"));
		for (const file of files) {
			const directory = yield* fs.realPath(path.dirname(file));
			if (repository ? !withinRoot(top, directory, path) : directory !== here) return false;
		}
		return true;
	}).pipe(Effect.orElseSucceed(() => false));
