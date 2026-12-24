import type { GitCommandError } from "@effected/git";
import { Git } from "@effected/git";
import type { GlobPatternError } from "@effected/glob";
import { GlobPattern, GlobSet } from "@effected/glob";
import { Walker, descend } from "@effected/walker";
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

const mayBeListed = (file: string): boolean =>
	MARKDOWN_NAME.test(file) && !file.split("/").some((segment) => PRUNED.has(segment));

/**
 * Which paths, relative to the project root, `[markdown] files` and `exclude` select, or why that cannot be told: decode
 * refuses an entry that does not compile alone, and the whole list shares one expansion budget. `undefined` when `files`
 * is not set.
 */
const selectedBy = ({
	markdown,
}: OkfitConfig): Result.Result<(file: string) => boolean, GlobPatternError> | undefined =>
	markdown?.files === undefined
		? undefined
		: Result.map(
				GlobSet.compileResult([...markdown.files, ...(markdown.exclude ?? []).map((glob) => `!${glob}`)]),
				(globs) => (file) => mayBeListed(file) && globs.matches(file),
			);

/** Whether everything below a directory, relative to the project root, is left out by one glob of `exclude`. */
const leftOutWhole = ({ markdown }: OkfitConfig): ((directory: string) => boolean) => {
	const directories = (markdown?.exclude ?? []).flatMap((glob) => {
		if (!glob.endsWith("/**")) return [];
		const compiled = GlobPattern.compileResult(glob.slice(0, -"/**".length));
		return Result.isFailure(compiled) ? [] : [compiled.success];
	});
	return (directory) => directories.some((glob) => glob.matches(directory));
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
 * nor the disk is asked, so an ignored file, a link and one that is not there are answered too. Where the globs cannot be
 * compiled together every Markdown file is answered, so that a caller asks {@link repositoryFiles}, which fails with why.
 *
 * @public
 */
export const repositoryCandidate = (
	set: Pick<BundleSet, "bundles" | "checkouts" | "config" | "projectRoot">,
	path: Path.Path,
): ((absolute: string) => string | undefined) => {
	const selected = selectedBy(set.config);
	if (selected === undefined) return () => undefined;
	const selects = Result.getOrElse(selected, () => mayBeListed);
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

/** Whether git ignores the directory itself, so that it lists nothing in it. */
const isIgnored = (root: string) =>
	Effect.gen(function* () {
		return (yield* (yield* Git).checkIgnore(root, [root])).length > 0;
	}).pipe(Effect.orElseSucceed(() => false));

/** Whether git is missing on this machine and no repository holds `root`, so there is nothing it could have said. */
const isWithoutGit = (root: string, error: GitCommandError) =>
	Effect.gen(function* () {
		if (error.kind !== "failed" || error.exitCode !== undefined) return false;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const chain = yield* Walker.ascendToMarker(root, [".git"]);
		return !(yield* fs.exists(path.join(chain.at(-1) ?? root, ".git")));
	}).pipe(Effect.orElseSucceed(() => false));

/**
 * The files under `root` the globs match, by a walk that enters neither {@link PRUNED} nor a directory `isLeftOut` names,
 * nor one below another repository, follows no link and reads only the directories a match can lie in.
 */
const walked = (root: string, globs: ReadonlyArray<string>, isLeftOut: (absolute: string) => boolean) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		// The kit prunes by name alone, so a directory left out by its place answers as an empty one.
		const guarded: FileSystem.FileSystem = {
			...fs,
			readDirectory: (directory, options) =>
				isLeftOut(directory) || !withinRoot(root, directory, path)
					? Effect.succeed([])
					: Effect.map(fs.readDirectory(directory, options), (names) =>
							directory !== root && names.includes(".git") ? [] : names,
						),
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
 * a walk with the walker's own depth cap, which enters no other repository. A project directory git ignores has no files
 * and is the one entry of `unread`. A file under the root of any bundle of the set, present or not, or in a declared
 * checkout is never one, nor is one in `.git` or `node_modules`, a link, or a file behind one. With no `files` in the
 * config neither git nor the disk is asked. The set's config is the project's, so a mounted bundle's own config has no say.
 *
 * @public
 */
export const repositoryFiles = Effect.fn("Repository.files")(function* (
	set: BundleSet,
): Effect.fn.Return<RepositoryFiles, RepositoryFilesError, Git | FileSystem.FileSystem | Path.Path> {
	const selected = selectedBy(set.config);
	if (selected === undefined) return NO_FILES;
	if (Result.isFailure(selected))
		return yield* new RepositoryFilesError({
			reason: `its globs and those of exclude cannot be compiled together (${selected.failure.message})`,
		});
	const selects = selected.success;
	const path = yield* Path.Path;
	const { projectRoot } = set;
	const real = Option.getOrElse(
		yield* realOrAbsent(projectRoot).pipe(Effect.orElseSucceed(() => Option.none<string>())),
		() => projectRoot,
	);
	const held = heldBy(set, path);
	const isHeld = (file: string): boolean => held(path.join(projectRoot, file)) || held(path.join(real, file));
	const failed = (error: unknown) => new RepositoryFilesError({ reason: describeFailure(error) });
	const isLeftOut = leftOutWhole(set.config);
	const walk = Effect.suspend(() =>
		walked(real, set.config.markdown?.files ?? [], (directory) => {
			const relative = path.relative(real, directory);
			return isHeld(relative) || isLeftOut(relative.split(path.sep).join("/"));
		}),
	);
	const { files, unread } = yield* listed(projectRoot).pipe(
		Effect.map((found) => ({ files: found, unread: [] as ReadonlyArray<UnreadRepositoryFile> })),
		Effect.catchTags({
			NotARepositoryError: () => walk,
			GitCommandError: (error) =>
				Effect.gen(function* () {
					return yield* (yield* isWithoutGit(real, error)) ? walk : Effect.fail(error);
				}),
		}),
		Effect.mapError(failed),
	);
	if (files.length === 0 && unread.length === 0 && (yield* isIgnored(projectRoot))) {
		return { files: [], unread: [{ file: ".", reason: "git ignores the project's directory" }] };
	}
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
