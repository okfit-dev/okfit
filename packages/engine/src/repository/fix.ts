import type { FileSystem, Path } from "effect";
import { Effect, Result } from "effect";
import type { BundleSet } from "../config/set.js";
import type { FixWriteError } from "../errors.js";
import type { FixableFile, PlannedFix } from "../fixes/plan.js";
import { planFixes } from "../fixes/plan.js";
import type { RefusedFix } from "../fixes/write.js";
import { selects, writeFixes } from "../fixes/write.js";
import type { RepositoryFiles } from "./files.js";
import { repositoryLinter } from "./lint.js";
import { readRepositoryFile } from "./run.js";

/**
 * What {@link fixRepository} fixes and whether it writes.
 *
 * @public
 */
export interface FixRepositoryOptions {
	readonly set: BundleSet;
	/** What `repositoryFiles` listed, or a part of it: no other file is read or written. */
	readonly listed: RepositoryFiles;
	/** Codes to fix, a namespace (`markdown`) standing for each of its codes; absent, every code. */
	readonly codes?: ReadonlyArray<string>;
	/** Plan and write nothing. */
	readonly dryRun: boolean;
}

/**
 * What {@link fixRepository} did, or with `dryRun` would do.
 *
 * @public
 */
export interface RepositoryFixes {
	/** The files written, by path. */
	readonly edits: ReadonlyArray<PlannedFix>;
	/** The files with a fix to apply that were not written, and why. */
	readonly refused: ReadonlyArray<RefusedFix>;
	/** `false` when the fixes of a file kept changing each other; each such file is in `refused`. */
	readonly settled: boolean;
}

/**
 * Applies the safe fixes of what `lintRepository` finds in the files outside every bundle, with the plan and the writer of
 * a bundle's fixes (`applyFixes`): each write atomic, confined to the project root, never through a link, and refused for a
 * file that no longer holds the text the plan was made from.
 *
 * @remarks
 * A write that fails for another reason fails with `FixWriteError`, which names the files already written.
 *
 * @public
 */
export const fixRepository = Effect.fn("Repository.fix")(function* (
	options: FixRepositoryOptions,
): Effect.fn.Return<RepositoryFixes, FixWriteError, FileSystem.FileSystem | Path.Path> {
	const { set, codes } = options;
	const root = set.projectRoot;
	const lint = repositoryLinter(set);
	const texts = new Map<string, string>();
	yield* Effect.forEach(
		options.listed.files,
		(file) =>
			Effect.map(readRepositoryFile(root, file), (text) => {
				if (text !== undefined && Result.isSuccess(text)) texts.set(file, text.success);
			}),
		{ concurrency: 16, discard: true },
	);
	/** After the first round only the changed files are judged again: a file's findings are of its own text. */
	const check = (changed: ReadonlyMap<string, string>) =>
		Effect.forEach(changed.size === 0 ? texts : changed, ([file, text]) =>
			Effect.map(
				lint(file, text),
				(found): FixableFile => ({ file, text, diagnostics: Result.getOrElse(found, () => []) }),
			),
		);
	const plan = yield* planFixes({
		check,
		applies: ({ fix, code }) => fix?.safe === true && (codes === undefined || selects(codes, code)),
	});
	const written = yield* writeFixes({ root, place: "project", plan, dryRun: options.dryRun });
	return { ...written, settled: plan.settled };
});
