import { Walker } from "@effected/walker";
import { Effect, FileSystem, Path } from "effect";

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
 * The root of the git repository a bundle at `real` (its real path) lies in when that is not the working repository
 * `workingRepository`: a clone below it that the consumer's repository ignores, or a submodule no `[checkouts]` table
 * declares. `undefined` when the bundle's nearest `.git` is the working repository's or there is none.
 *
 * @remarks
 * Naming a directory as a bundle is not trust in the repository it lies in: that repository's content (its plugins
 * included) is another author's, which is why a declared checkout needs `trusted = true`. Found by the same file system
 * walk as {@link repositoryAbove}; a path that cannot be inspected answers as nested (fail closed).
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
