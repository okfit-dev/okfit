import type { Git } from "@effected/git";
import type { GlobPattern } from "@effected/glob";
import type { DescendError } from "@effected/walker";
import type { Effect, FileSystem, Option, Path, PlatformError } from "effect";
import { Context } from "effect";
import type { Digest } from "effect/crypto";
import type { DiagnosticRange } from "./Diagnostic.js";

/**
 * The state outside the fact graph a memoized check may declare it reads: `git` (the repository the bundle sits in),
 * `disk` (the files under the project) and `secrets` (the secret scanner of the project). A check names the ones it uses
 * in `requires`. A profile's manifest may name `git` and `disk` only.
 *
 * @public
 */
export type OutsideState = "git" | "disk" | "secrets";

/**
 * The members of the kit's `Git` service a check can ask {@link GitFacts} for: what provenance's derivation
 * (`repoRoot`, `show`, `log`) and the untracked-resource classification (`submoduleStatus`, `lsFiles`, `checkIgnore`)
 * call, `treeIdentity` for "is this bundle in git", and the untracked and ignored sets (`untrackedFiles`,
 * `ignoredFiles`).
 *
 * @public
 */
export type GitFactsMember =
	| "repoRoot"
	| "show"
	| "log"
	| "treeIdentity"
	| "lsFiles"
	| "checkIgnore"
	| "submoduleStatus"
	| "untrackedFiles"
	| "ignoredFiles";

/**
 * Where a file sits in a repository: `root` is the real path of the directory the repository's top level was asked as,
 * `path` the posix path of the file under it when the file lies inside it physically, and `None` when it does not or
 * that cannot be proved.
 *
 * @public
 */
export interface RepositoryLocation {
	readonly root: string;
	readonly path: Option.Option<string>;
}

/**
 * What {@link GitFacts} answers: the kit's own signatures for {@link GitFactsMember}, read-only, and `locate`. An answer
 * is cached per revision of the repository (its `HEAD` and index stamp), so two calls of one member with the same
 * arguments at one revision spawn git once. A repository whose own config okfit will not run git under fails a call as
 * `RepositoryConfigRefusedError`, in place of the kit's refusal.
 *
 * What the work tree holds is not in that revision: `untrackedFiles`, `ignoredFiles`, `checkIgnore`, `submoduleStatus`
 * and `show` of a ref that is neither `HEAD` nor a full commit id change with `HEAD` and the index still, so they are
 * kept per git revision AND disk revision, which moves on every `full` event. A check that reads one of them declares
 * `requires: ["git", "disk"]`, so that the runner records the disk revision too and runs the check again when it moves.
 * (`lsFiles` reads the index and `log` and `show` of `HEAD` or a commit id read history: the git revision is all they
 * depend on.)
 *
 * `locate(root, file)` is the one member that is not git's: whether `file` is physically inside the repository whose top
 * level is `root` (the kit's `relativeWithin`, `missing: "refuse"`, over the real path of `root`), which a derivation from
 * git history needs so that a link leaving the repository is never dated by a path git would guess. It is a file system
 * fact, kept per disk revision like the disk answers (and needing no git), so a link retargeted since the last `full`
 * event is seen by this one. A check that must rerun when that changes declares `disk` as well.
 *
 * @public
 */
export type GitFactsShape = Pick<Git["Service"], GitFactsMember> & {
	readonly locate: (root: string, file: string) => Effect.Effect<RepositoryLocation, PlatformError.PlatformError>;
};

/**
 * Git state, on demand and cached per git revision. A memoized check that requires it declares `requires: ["git"]`: the
 * runner then stores the revision its first answer was read at and reruns the check when it moves (a run that asks git
 * nothing depends on none, and the revision is not even read for it), and never runs it on a keystroke (`edit`) event.
 * A nested repository's changes are not part of the stamp. See {@link GitFactsShape} for the members that also need
 * `disk`.
 *
 * @public
 */
export class GitFacts extends Context.Service<GitFacts, GitFactsShape>()("@okfit/core/GitFacts") {}

/**
 * The options of {@link DiskFactsShape.matches}: where to look and which entries match, as `descend` takes them.
 *
 * @public
 */
export interface DiskMatchOptions {
	/** The absolute directory the pattern is resolved against. */
	readonly cwd: string;
	/** Which entry kinds match; `"file"` by default. */
	readonly match?: "file" | "directory" | "any";
	/** Directory names never entered. */
	readonly prune?: ReadonlyArray<string>;
	/** What an unreadable directory does: `"skip"` (the default here) or `"fail"`. */
	readonly onUnreadable?: "fail" | "skip";
}

/**
 * What {@link DiskFactsShape.digest} came to: the digest of a file's content, or why there is none. `too-large` is over
 * the engine's bound, `lfs-pointer` a Git LFS pointer in place of the file it stands for, `not-regular` a FIFO, a
 * socket or a device, and `unreadable` everything else (absent, a directory, no permission, a link that leaves the root, a
 * file that changed while it was read). An answer that is not a digest never means "unchanged".
 *
 * @public
 */
export type FileDigest =
	| { readonly _tag: "Digest"; readonly digest: string }
	| { readonly _tag: "None"; readonly reason: "too-large" | "lfs-pointer" | "not-regular" | "unreadable" };

/**
 * What {@link DiskFacts} answers: the file system reads a check makes (through the engine's overlay, so an open
 * buffer shadows the file on disk).
 *
 * @public
 */
export interface DiskFactsShape {
	/** Whether the path exists. */
	readonly exists: (path: string) => Effect.Effect<boolean, PlatformError.PlatformError>;
	/** The path's information, a link followed. */
	readonly stat: (path: string) => Effect.Effect<FileSystem.File.Info, PlatformError.PlatformError>;
	/** The path's information, a link not followed: what `lstat` answers for a link is the link. */
	readonly lstat: (path: string) => Effect.Effect<FileSystem.File.Info, PlatformError.PlatformError>;
	/** The path with every link resolved. */
	readonly realPath: (path: string) => Effect.Effect<string, PlatformError.PlatformError>;
	/**
	 * The real path of `candidate` when it stays inside the real path of `base`, else `None`: outside, a NUL byte, or
	 * anything that stops the candidate's real path from being resolved (a dangling link, a loop, an unreadable
	 * directory). A candidate that does not exist yet is contained when its real existing ancestor is, and `base` itself
	 * must exist (`None` when it does not). Only a failure to read `base` other than its absence fails the call. Nothing
	 * is read or listed beyond the resolution.
	 */
	readonly confinedReal: (
		base: string,
		candidate: string,
	) => Effect.Effect<Option.Option<string>, PlatformError.PlatformError>;
	/**
	 * The posix, base-relative path of `absolute` when it lies inside `base` physically, else `None` (the kit's
	 * `relativeWithin` with `missing: "refuse"`).
	 */
	readonly relativeWithin: (base: string, absolute: string) => Effect.Effect<Option.Option<string>>;
	/**
	 * The paths under `options.cwd` that a compiled glob matches (the kit's `descend`), as the walk gave them. A compiled
	 * pattern keeps its matching options to itself, so an answer is kept per pattern value: build a pattern once and
	 * reuse it to share the answer.
	 */
	readonly matches: (
		pattern: GlobPattern,
		options: DiskMatchOptions,
	) => Effect.Effect<ReadonlyArray<string>, DescendError>;
	/**
	 * The okfit digest (16 hex characters of SHA-256) of the file `target` as it is saved on disk, CRLF read as LF. The read
	 * is confined to `root`, bounded, and never opens what is not a regular file. Unlike the other members it does not see an
	 * open buffer: the digest says what every other reader of the disk would find.
	 */
	readonly digest: (root: string, target: string) => Effect.Effect<FileDigest>;
}

/**
 * The file system, on demand and cached per disk revision, which moves on every `full` event. A memoized check that
 * requires it declares `requires: ["disk"]`.
 *
 * @public
 */
export class DiskFacts extends Context.Service<DiskFacts, DiskFactsShape>()("@okfit/core/DiskFacts") {}

/**
 * One secret a scanner found: the id of the rule that found it and where it is (`undefined` when the scanner named no place
 * in the text, which makes it no less a secret). It never holds the value, or any text the
 * scanner gave about it.
 *
 * @public
 */
export interface FoundSecret {
	readonly rule: string;
	readonly range: DiagnosticRange | undefined;
}

/**
 * What a scan of one text came to: every secret found, or `Incomplete` when a scan did not finish (the text is larger than
 * the scanner takes, or holds too many), with what was found all the same. It is never the same as finding none.
 *
 * @public
 */
export type SecretScan =
	| { readonly _tag: "Scanned"; readonly found: ReadonlyArray<FoundSecret> }
	| { readonly _tag: "Incomplete"; readonly found: ReadonlyArray<FoundSecret> };

/**
 * What {@link SecretFacts} answers for the bundle being checked.
 *
 * @public
 */
export interface SecretFactsShape {
	/** Scans the text of one file of the bundle. `file` is its bundle-relative path. */
	readonly scan: (file: string, text: string) => Effect.Effect<SecretScan>;
}

/**
 * The project's secret scanner. It runs in process and reads only the text it is given, so a check that requires it runs on
 * a keystroke (`edit`) event too. A memoized check that requires it declares `requires: ["secrets"]`, and runs again when
 * the scanner's config changes.
 *
 * @public
 */
export class SecretFacts extends Context.Service<SecretFacts, SecretFactsShape>()("@okfit/core/SecretFacts") {}

/**
 * The services a memoized check's `run` may require: `Digest`, `Path` (pure path operations, so a check imports no
 * `node:path`) and the outside-state services (a check that uses one declares it in `requires`).
 *
 * @public
 */
export type EngineFactServices = Digest.Digest | Path.Path | GitFacts | DiskFacts | SecretFacts;

/**
 * The service a declared outside state stands for: `GitFacts` for `git`, `DiskFacts` for `disk`, `SecretFacts` for
 * `secrets`.
 *
 * @public
 */
export type OutsideService<Q extends OutsideState> =
	| ("git" extends Q ? GitFacts : never)
	| ("disk" extends Q ? DiskFacts : never)
	| ("secrets" extends Q ? SecretFacts : never);
