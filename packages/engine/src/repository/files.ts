import { Git } from "@effected/git";
import { GlobPattern, GlobSet } from "@effected/glob";
import { descend } from "@effected/walker";
import type { OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Option, Path, Result, Runtime, Schema } from "effect";
import type { BundleSet } from "../config/set.js";
import { classifyLink } from "../confinement.js";
import { describeFailure } from "../failureText.js";
import { heldBy, realOrAbsent, withinRoot } from "../validate/repository.js";

/**
 * The Markdown files outside every bundle could not be listed: git answered with an error, or the walk of a project that
 * has no repository reached its depth cap. Never a shorter list, which would read as a clean report.
 *
 * @public
 */
export class RepositoryFilesError extends Schema.TaggedError<RepositoryFilesError>()("RepositoryFilesError", {
	reason: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 3;
	override get message(): string {
		return `the files of [markdown] files could not be listed: ${this.reason}`;
	}
}

/** One file or directory of the project that could not be read, relative to the project root, and why. @public */
export interface UnreadRepositoryFile {
	readonly file: string;
	readonly reason: string;
}

/** What {@link repositoryFiles} lists. @public */
export interface RepositoryFiles {
	/** Relative to the project root, with `/`, sorted. */
	readonly files: ReadonlyArray<string>;
	/** The directories a walk could not list; none where git lists the files. */
	readonly unread: ReadonlyArray<UnreadRepositoryFile>;
}

/** What a Markdown file is named. A glob such as `docs/**` selects no other file. */
const MARKDOWN_NAME = /\.(?:md|mdx|markdown)$/i;

/** What no listing enters, a repository that tracks one included. */
const PRUNED: ReadonlySet<string> = new Set([".git", "node_modules"]);

const NO_FILES: RepositoryFiles = { files: [], unread: [] };

/** Which paths, relative to the project root, `[markdown] files` and `exclude` select; `undefined` when `files` is not set. */
const selectedBy = ({ markdown }: OkfitConfig): ((file: string) => boolean) | undefined => {
	if (markdown?.files === undefined) return undefined;
	const compiled = GlobSet.compileResult([...markdown.files, ...(markdown.exclude ?? []).map((glob) => `!${glob}`)]);
	// Decode refuses an entry that does not compile alone; the whole list shares one expansion budget.
	if (Result.isFailure(compiled)) return () => false;
	const globs = compiled.success;
	return (file) =>
		MARKDOWN_NAME.test(file) && !file.split("/").some((segment) => PRUNED.has(segment)) && globs.matches(file);
};

/**
 * Whether the project lints Markdown files outside its bundles (`[markdown] files`). When it does not, nothing here asks
 * git or the disk.
 *
 * @public
 */
export const lintsRepositoryFiles = (set: Pick<BundleSet, "config">): boolean =>
	set.config.markdown?.files !== undefined;

/**
 * Whether the path of a file could be one {@link repositoryFiles} lists, by the config alone: answers it relative to the
 * project root when `[markdown] files` selects it and no bundle or checkout holds it, and `undefined` otherwise. Neither git
 * nor the disk is asked, so an ignored file, a link and one that is not there are answered too.
 *
 * @public
 */
export const repositoryCandidate = (
	set: Pick<BundleSet, "bundles" | "checkouts" | "config" | "projectRoot">,
	path: Path.Path,
): ((absolute: string) => string | undefined) => {
	const selects = selectedBy(set.config);
	if (selects === undefined) return () => undefined;
	const held = heldBy(set, path);
	return (absolute) => {
		if (!withinRoot(set.projectRoot, absolute, path) || held(absolute)) return undefined;
		const file = path.relative(set.projectRoot, absolute).split(path.sep).join("/");
		return selects(file) ? file : undefined;
	};
};

/**
 * Every file git lists under `root` that is a file: the tracked ones, less links and nested repositories, and the
 * untracked ones it does not ignore.
 */
const listed = (root: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const [tracked, untracked] = yield* Effect.all([git.lsFiles(root), git.untrackedFiles(root, { relative: true })]);
		return [...tracked.filter(({ mode }) => mode.startsWith("100")).map(({ path }) => path), ...untracked];
	});

/**
 * The files under `root` the globs match, by a walk that enters neither {@link PRUNED} nor a directory `isHeld` names,
 * follows no link and reads only the directories a match can lie in.
 */
const walked = (root: string, globs: ReadonlyArray<string>, isHeld: (absolute: string) => boolean) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		// The kit prunes by name alone, so a directory left out by its place answers as an empty one.
		const guarded: FileSystem.FileSystem = {
			...fs,
			readDirectory: (directory, options) =>
				isHeld(directory) || !withinRoot(root, directory, path)
					? Effect.succeed([])
					: fs.readDirectory(directory, options),
		};
		const files = new Set<string>();
		const unread = new Map<string, UnreadRepositoryFile>();
		for (const glob of globs) {
			if (glob.startsWith("!")) continue;
			const pattern = GlobPattern.compileResult(glob);
			if (Result.isFailure(pattern)) continue;
			const found = yield* descend(pattern.success, {
				cwd: root,
				match: "file",
				prune: [...PRUNED],
				onUnreadable: "record",
			}).pipe(Effect.provideService(FileSystem.FileSystem, guarded));
			for (const file of found.matches) files.add(file);
			for (const { path: file, cause } of found.unreadable)
				unread.set(file, {
					file: file === "" ? "." : file,
					reason: `the directory cannot be listed (${cause.reason._tag})`,
				});
		}
		return { files: [...files], unread: [...unread.values()] };
	});

/**
 * The Markdown files of the project that lie in no bundle and that `[markdown] files` selects, `exclude` taken out.
 *
 * @remarks
 * Of the files git lists for the project root (tracked, and untracked but not ignored); where there is no repository, of
 * a walk with the walker's own depth cap. A file under the root of any bundle of the set, present or not, or in a declared
 * checkout is never one, nor is one in `.git` or `node_modules`, a link, or a file behind one. With no `files` in the
 * config neither git nor the disk is asked. The set's config is the project's, so a mounted bundle's own config has no say.
 *
 * @public
 */
export const repositoryFiles = Effect.fn("Repository.files")(function* (
	set: BundleSet,
): Effect.fn.Return<RepositoryFiles, RepositoryFilesError, Git | FileSystem.FileSystem | Path.Path> {
	const selects = selectedBy(set.config);
	if (selects === undefined) return NO_FILES;
	const path = yield* Path.Path;
	const { projectRoot } = set;
	const real = Option.getOrElse(
		yield* realOrAbsent(projectRoot).pipe(Effect.orElseSucceed(() => Option.none<string>())),
		() => projectRoot,
	);
	const held = heldBy(set, path);
	const isHeld = (file: string): boolean => held(path.join(projectRoot, file)) || held(path.join(real, file));
	const failed = (error: unknown) => new RepositoryFilesError({ reason: describeFailure(error) });
	const { files, unread } = yield* listed(projectRoot).pipe(
		Effect.map((found) => ({ files: found, unread: [] as ReadonlyArray<UnreadRepositoryFile> })),
		Effect.catchTag("NotARepositoryError", () =>
			walked(real, set.config.markdown?.files ?? [], (directory) => isHeld(path.relative(real, directory))),
		),
		Effect.mapError(failed),
	);
	const wanted = [...new Set(files)].filter((file) => selects(file) && !isHeld(file)).toSorted();
	const confined = yield* Effect.filter(
		wanted,
		(file) =>
			classifyLink(projectRoot, file).pipe(
				Effect.map(({ _tag }) => _tag === "Confined"),
				// What cannot be asked is kept: the read says why it cannot be read.
				Effect.orElseSucceed(() => true),
			),
		{ concurrency: 16 },
	);
	return { files: confined, unread };
});
