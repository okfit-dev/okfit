import type { Git } from "@effected/git";
import type { GlobPattern } from "@effected/glob";
import { descend, relativeWithin } from "@effected/walker";
import type { DiskFactsShape, DiskMatchOptions, GitFactsShape } from "@okfit/core";
import type { RepositoryTrustValue } from "@okfit/profiles";
import { RepositoryConfigRefusedError, RepositoryTrust, inBundleRepository } from "@okfit/profiles";
import { Cause, Deferred, Effect, Exit, FileSystem, Option, Path } from "effect";
import type { FactGraph, Source } from "../facts/FactGraph.js";
import { confinedReal } from "../validate/repository.js";

/** The revision of a root that is in no git work tree: every read of it answers the same. */
const OUTSIDE = "outside";

/** The members of the kit's `Git` service {@link GitFacts} answers, each cached per git revision. */
const GIT_MEMBERS = [
	"repoRoot",
	"show",
	"log",
	"treeIdentity",
	"lsFiles",
	"checkIgnore",
	"submoduleStatus",
	"untrackedFiles",
	"ignoredFiles",
] as const;

/**
 * The members whose answer depends on the work tree beyond `HEAD` and the index: what is untracked or ignored (a new file, a
 * `.gitignore` or `info/exclude` edit, a nested repository) changes with neither moving. They are kept per git revision AND
 * disk revision, so a `full` event asks git again. `lsFiles` reads the index, whose stamp is in the git revision, and
 * `show` and `log` read history, which only `HEAD` moving changes; `show` of any other ref (a branch, a tag) is
 * worktree-dependent too, since a ref can move with neither.
 */
const WORKTREE_MEMBERS: ReadonlySet<string> = new Set([
	"untrackedFiles",
	"ignoredFiles",
	"checkIgnore",
	"submoduleStatus",
]);

/** A full commit id: a ref that names one object forever, so an answer read at it needs no revision beyond the git one. */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/** Whether a call of `member` with `args` is answered from the work tree, beyond what the git revision holds. */
const dependsOnWorktree = (member: string, args: ReadonlyArray<unknown>): boolean => {
	if (WORKTREE_MEMBERS.has(member)) return true;
	if (member !== "show") return false;
	const ref = args[1];
	return !(ref === "HEAD" || (typeof ref === "string" && FULL_SHA.test(ref)));
};

/** Reads that locate the repository from the directory alone, as `Derivation.generatedAt` does first. */
const CLEAN = { ignoreRepositoryEnv: true } as const;

/** One kept answer per question: a deferred, so a second asker waits for the first instead of asking again. */
type Table = Map<string, Deferred.Deferred<unknown, unknown>>;

/**
 * Runs `effect` once for `key` in `table` and answers every asker with its outcome. A failure is not kept: it leaves the
 * table, so the next ask runs again. An interruption counts as one: the entry is registered and its clean-up attached
 * with no interruption point between them, so an ask interrupted as it starts never leaves a deferred nobody completes.
 *
 * @internal
 */
export const memoIn =
	(table: Table, key: string) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
		Effect.uninterruptibleMask((restore) =>
			Effect.suspend(() => {
				const held = table.get(key) as Deferred.Deferred<A, E> | undefined;
				if (held !== undefined) return restore(Deferred.await(held));
				const created = Deferred.makeUnsafe<A, E>();
				table.set(key, created as Deferred.Deferred<unknown, unknown>);
				return restore(effect).pipe(
					Effect.onExit((exit) => {
						if (Exit.isFailure(exit)) table.delete(key);
						return Deferred.done(created, exit);
					}),
				);
			}),
		);

/**
 * What the outside-state services need: the fact graph (their revisions are sources in it), the services their answers
 * come from (the engine's overlay file system among them) and the disk revision source the engine moves.
 *
 * @internal
 */
export interface OutsideEnv {
	readonly facts: FactGraph;
	readonly git: Git["Service"];
	/** The engine's file system: the overlay, so an open buffer shadows the file on disk. */
	readonly fileSystem: FileSystem.FileSystem;
	readonly path: Path.Path;
	/** Moves on every `full` event: the disk answers are kept for one value of it. */
	readonly diskRevision: Source<number>;
}

/**
 * What one run of a check read from git: the git revision its first answer was made at, `undefined` while it has asked
 * for nothing. A check that never asks (a document no tier of it concerns) is owed again only when its own reads move.
 *
 * @internal
 */
export interface GitUsage {
	revision: string | undefined;
}

/**
 * The outside-state services of one engine.
 *
 * @internal
 */
export interface Outside {
	/** `GitFacts` for a root: the kit's members, each cached per (root, git revision, trust); `usage` notes the revision. */
	readonly gitFor: (root: string, usage: GitUsage) => GitFactsShape;
	/** `DiskFacts`: file reads through the overlay, cached per disk revision. */
	readonly disk: DiskFactsShape;
	/**
	 * A new `full` event for a root: the git revision is read afresh at the next {@link Outside.revisionNow} (and by no
	 * other call), so a bundle nothing asks git about never spawns it.
	 */
	readonly begin: (root: string) => void;
	/**
	 * The git revision of the repository a root sits in, read once per event: the work tree's physical identity, `HEAD`
	 * and the index file's stamp. `outside` for a root in no work tree. A git that cannot answer (not a refusal) gives a
	 * revision no other read gives, so the next `full` event asks again. A refusal of the repository's own config fails.
	 * Spawns git, on the first ask of an event.
	 */
	readonly revisionNow: (root: string) => Effect.Effect<string, RepositoryConfigRefusedError>;
	/** The revision {@link Outside.revisionNow} gave this event, `undefined` when git has not been asked. */
	readonly peek: (root: string) => string | undefined;
	/** Reads the git revision with the kit, with no cache: what {@link Outside.revisionNow} keeps for the event. */
	readonly readGitRevision: (root: string) => Effect.Effect<string, RepositoryConfigRefusedError>;
	/**
	 * Forgets every answer kept for a root and every disk answer, so the next ask of each is made afresh: what a refresh
	 * request is for. The git revision is not touched (it is read again at the next event); only the answers go.
	 */
	readonly drop: (root: string) => void;
	/** Drops everything kept for a root. */
	readonly release: (root: string) => void;
}

/**
 * Builds the outside-state services over a fact graph. `GitFacts` and `DiskFacts` answer on demand and keep each answer
 * for as long as the revision of its source stays: a repository's (its `HEAD` and index stamp, read by
 * {@link Outside.readGitRevision}) or the disk's (the engine's `diskRevision`). Git answers run under the trust of the
 * calling scope (`inBundleRepository`), which is part of what an answer is kept under.
 *
 * @internal
 */
export const makeOutside = (env: OutsideEnv): Outside => {
	const { facts, git, fileSystem, path, diskRevision } = env;
	/** Every revision an unanswerable git was given: each is new, so nothing is reused after one. */
	let unavailable = 0;

	/** The revision of each root's repository as this event read it, and the reads in flight. */
	const read = new Map<string, string>();
	const reading: Table = new Map();

	/** The answers kept for a root and a scope (git alone, or git and disk): reset when the key under which they were made moves. */
	const kept = new Map<string, { readonly key: string; readonly table: Table }>();
	const tableOf = (root: string, trust: RepositoryTrustValue, revision: string, worktree: boolean): Table => {
		const key = [
			revision,
			trust.consumer ? "consumer" : "checkout",
			trust.sealed ? "sealed" : "",
			worktree ? facts.current(diskRevision) : "",
		].join("\0");
		const slot = `${root}\0${worktree ? "worktree" : "git"}`;
		const held = kept.get(slot);
		if (held !== undefined && held.key === key) return held.table;
		const table: Table = new Map();
		kept.set(slot, { key, table });
		return table;
	};

	/** The repo-relative path of `file` and the real path of the root, through the overlay file system. */
	const locate = (base: string, file: string) =>
		Effect.gen(function* () {
			const realRoot = yield* fileSystem.realPath(base);
			const inside = yield* relativeWithin(realRoot, file, { missing: "refuse" }).pipe(
				Effect.provideService(FileSystem.FileSystem, fileSystem),
				Effect.provideService(Path.Path, path),
			);
			return { root: realRoot, path: inside };
		});

	const gitFor = (root: string, usage: GitUsage): GitFactsShape => {
		const asked = (key: string, worktree: boolean, effect: Effect.Effect<unknown, unknown>) =>
			Effect.gen(function* () {
				const trust = yield* RepositoryTrust;
				const revision = yield* revisionNow(root);
				usage.revision ??= revision;
				return yield* memoIn(tableOf(root, trust, revision, worktree), key)(effect);
			});
		const members: Record<string, unknown> = {};
		for (const member of GIT_MEMBERS) {
			members[member] = (...args: ReadonlyArray<unknown>) =>
				asked(
					`${member}\0${JSON.stringify(args)}`,
					dependsOnWorktree(member, args),
					inBundleRepository(
						Effect.suspend(() => Reflect.apply(git[member], git, args) as Effect.Effect<unknown, unknown>),
					),
				);
		}
		// The containment proof reads the file system, so it is kept per disk revision with the disk answers: asking it needs
		// no git, and a link retargeted since the last `full` event is seen by this one.
		members.locate = (base: string, file: string) => onDisk(`locate\0${base}\0${file}`, locate(base, file));
		// Each member has the kit's own signature (and a `locate` of ours): the loop above is the one place that cannot say so.
		return members as unknown as GitFactsShape;
	};

	let diskKept: { readonly revision: number; readonly table: Table } | undefined;
	const diskTable = (): Table => {
		const revision = facts.current(diskRevision);
		if (diskKept !== undefined && diskKept.revision === revision) return diskKept.table;
		diskKept = { revision, table: new Map() };
		return diskKept.table;
	};
	/** A pattern is its source and options, and the options are private to it: two patterns are the same only when they are the one value. */
	const patternIds = new WeakMap<object, number>();
	let patternCount = 0;
	const idOf = (pattern: GlobPattern): number => {
		const held = patternIds.get(pattern);
		if (held !== undefined) return held;
		patternCount += 1;
		patternIds.set(pattern, patternCount);
		return patternCount;
	};
	const onDisk = <A, E>(key: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
		Effect.suspend(() => memoIn(diskTable(), key)(effect));

	const disk: DiskFactsShape = {
		exists: (target) => onDisk(`exists\0${target}`, fileSystem.exists(target)),
		stat: (target) => onDisk(`stat\0${target}`, fileSystem.stat(target)),
		lstat: (target) => onDisk(`lstat\0${target}`, fileSystem.lstat(target)),
		confinedReal: (base, candidate) =>
			onDisk(
				`confinedReal\0${base}\0${candidate}`,
				confinedReal(base, candidate).pipe(
					Effect.provideService(FileSystem.FileSystem, fileSystem),
					Effect.provideService(Path.Path, path),
				),
			),
		realPath: (target) => onDisk(`realPath\0${target}`, fileSystem.realPath(target)),
		relativeWithin: (base, absolute) =>
			onDisk(
				`relativeWithin\0${base}\0${absolute}`,
				relativeWithin(base, absolute, { missing: "refuse" }).pipe(
					Effect.provideService(FileSystem.FileSystem, fileSystem),
					Effect.provideService(Path.Path, path),
				),
			),
		matches: (pattern, options: DiskMatchOptions) =>
			onDisk(
				`matches\0${idOf(pattern)}\0${JSON.stringify(options)}`,
				descend(pattern, { ...options, onUnreadable: options.onUnreadable === "fail" ? "fail" : "skip" }).pipe(
					Effect.provideService(FileSystem.FileSystem, fileSystem),
					Effect.provideService(Path.Path, path),
				),
			),
	};

	/** `mtime`, size and inode of the index file: git replaces it on every change, so any of them moving says it did. */
	const indexStamp = (gitDir: string) =>
		fileSystem.stat(path.join(gitDir, "index")).pipe(
			Effect.map(
				(info) =>
					`${Option.match(info.mtime, { onNone: () => "?", onSome: (at) => at.getTime() })}:${info.size}:${Option.getOrElse(info.ino, () => "?")}`,
			),
			Effect.orElseSucceed(() => "no-index"),
		);

	const readGitRevision = (root: string): Effect.Effect<string, RepositoryConfigRefusedError> =>
		Effect.gen(function* () {
			// As `Derivation.generatedAt` locates the repository: from the directory alone, then as the environment says.
			const clean = yield* git.treeIdentity(root, CLEAN);
			const tree = Option.isSome(clean) ? clean : yield* git.treeIdentity(root);
			if (Option.isNone(tree)) return OUTSIDE;
			const options = Option.isSome(clean) ? CLEAN : {};
			const head = yield* git
				.revParse(root, "HEAD")
				.pipe(Effect.catchTag("UnknownRefError", () => Effect.succeed("unborn")));
			const gitDir = yield* git.gitDir(root, options);
			const index = yield* indexStamp(gitDir);
			return [tree.value.toplevel, tree.value.commonDir, head, index].join("\0");
		}).pipe(
			inBundleRepository,
			Effect.catchTag("NotARepositoryError", () => Effect.succeed(OUTSIDE)),
			// A refusal of the repository's config guards what runs there: it fails the call. Anything else is git being unable
			// to answer (or a bug in an answer), which the checks that read it say for themselves, so the engine goes on.
			Effect.catchCause((cause) => {
				if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
				const found = Cause.findErrorOption(cause);
				if (Option.isSome(found) && found.value instanceof RepositoryConfigRefusedError)
					return Effect.fail(found.value);
				return Effect.logWarning("the git revision could not be read", cause).pipe(
					Effect.map(() => `unavailable:${++unavailable}`),
				);
			}),
		);

	const revisionNow = (root: string): Effect.Effect<string, RepositoryConfigRefusedError> =>
		memoIn(
			reading,
			root,
		)(
			readGitRevision(root).pipe(
				Effect.tap((revision) =>
					Effect.sync(() => {
						read.set(root, revision);
					}),
				),
			),
		);

	return {
		gitFor,
		disk,
		begin: (root) => {
			reading.delete(root);
			read.delete(root);
		},
		revisionNow,
		peek: (root) => read.get(root),
		readGitRevision,
		drop: (root) => {
			kept.delete(`${root}\0git`);
			kept.delete(`${root}\0worktree`);
			diskKept = undefined;
		},
		release: (root) => {
			reading.delete(root);
			read.delete(root);
			kept.delete(`${root}\0git`);
			kept.delete(`${root}\0worktree`);
		},
	};
};
