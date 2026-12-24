import type { Git } from "@effected/git";
import type { Diagnostic } from "@okfit/core";
import { readConfinedPrefix } from "@okfit/core";
import type { FileSystem } from "effect";
import { Effect, Path, Result } from "effect";
import type { BundleSet } from "../config/set.js";
import type { RepositoryFiles, RepositoryFilesError, UnreadRepositoryFile } from "./files.js";
import { repositoryFiles } from "./files.js";
import { repositoryLinter } from "./lint.js";

/** A larger file is not judged, and is reported as not read. */
const MAX_FILE_BYTES = 1024 * 1024;

/**
 * Whether a file of this text is larger than {@link lintRepository} reads: an editor leaves such a buffer alone too.
 *
 * @public
 */
export const isRepositoryFileTooLarge = (text: string): boolean =>
	// No character takes more than three bytes a code unit, so the bytes of most texts need no counting.
	text.length * 3 > MAX_FILE_BYTES && new TextEncoder().encode(text).length > MAX_FILE_BYTES;

/**
 * What {@link lintRepository} found.
 *
 * @public
 */
export interface RepositoryRun {
	/** The files that were judged, relative to the project root, sorted. */
	readonly files: ReadonlyArray<string>;
	/** The findings, in the order of `files`; each names its file relative to the project root and no bundle. */
	readonly diagnostics: ReadonlyArray<Diagnostic>;
	/** The files that were not judged, and the directories that could not be listed, with why. */
	readonly unread: ReadonlyArray<UnreadRepositoryFile>;
}

/** The text of one file of the project, read confined to it, or why it is not read; `undefined` for a file that is gone. */
export const readRepositoryFile = (projectRoot: string, file: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const { bytes, size } = yield* readConfinedPrefix(projectRoot, path.join(projectRoot, file), MAX_FILE_BYTES);
		return size > bytes.length
			? Result.fail({ reason: `it is larger than ${MAX_FILE_BYTES} bytes` })
			: Result.succeed(new TextDecoder("utf-8").decode(bytes));
	}).pipe(
		Effect.catch((error) =>
			Effect.succeed(
				error._tag === "PlatformError" && error.reason._tag === "NotFound"
					? undefined
					: Result.fail({
							reason: `it cannot be read (${error._tag === "PlatformError" ? error.reason._tag : "it leaves the project"})`,
						}),
			),
		),
	);

/**
 * Lints the Markdown files of the project that lie in no bundle and that `[markdown] files` selects.
 *
 * @remarks
 * See {@link repositoryFiles} for which files, and {@link repositoryLinter} for what is judged. A file git still lists and
 * the disk no longer holds is left out. With no `[markdown] files` nothing is asked and nothing is found. `only` is a
 * listing the caller has already, or a part of it, and git is not asked again.
 *
 * @public
 */
export const lintRepository = Effect.fn("Repository.lint")(function* (
	set: BundleSet,
	only?: RepositoryFiles,
): Effect.fn.Return<RepositoryRun, RepositoryFilesError, Git | FileSystem.FileSystem | Path.Path> {
	const listed = only ?? (yield* repositoryFiles(set));
	const lint = repositoryLinter(set);
	const judged = yield* Effect.forEach(
		listed.files,
		(file) =>
			Effect.gen(function* () {
				const text = yield* readRepositoryFile(set.projectRoot, file);
				if (text === undefined) return undefined;
				return { file, found: Result.isFailure(text) ? Result.fail(text.failure) : yield* lint(file, text.success) };
			}),
		{ concurrency: 16 },
	);
	const files: Array<string> = [];
	const diagnostics: Array<Diagnostic> = [];
	const unread: Array<UnreadRepositoryFile> = [...listed.unread];
	for (const one of judged) {
		if (one === undefined) continue;
		if (Result.isFailure(one.found)) {
			unread.push({ file: one.file, reason: one.found.failure.reason });
			continue;
		}
		files.push(one.file);
		for (const diagnostic of one.found.success) diagnostics.push(diagnostic);
	}
	return { files, diagnostics, unread };
});
