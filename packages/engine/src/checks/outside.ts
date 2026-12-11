import type { Git } from "@effected/git";
import { descend, relativeWithin } from "@effected/walker";
import type { DiskFactsShape, DiskMatchOptions, GitFactsShape } from "@okfit/core";
import type { RepositoryTrustValue } from "@okfit/profiles";
import { RepositoryConfigRefusedError, RepositoryTrust, inBundleRepository } from "@okfit/profiles";
import { Cause, Deferred, Effect, Exit, FileSystem, Option, Path } from "effect";
import type { Change, FactGraph, Source } from "../facts/FactGraph.js";
import { set } from "../facts/FactGraph.js";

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

/** Reads that locate the repository from the directory alone, as `Derivation.generatedAt` does first. */
const CLEAN = { ignoreRepositoryEnv: true } as const;

/** One kept answer per question: a deferred, so a second asker waits for the first instead of asking again. */
type Table = Map<string, Deferred.Deferred<unknown, unknown>>;

/**
 * Runs `effect` once for `key` in `table` and answers every asker with its outcome. A failure is not kept: it leaves the
 * table, so the next ask runs again.
 */
const memoIn =
	(table: Table, key: string) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
		Effect.suspend(() => {
			const held = table.get(key) as Deferred.Deferred<A, E> | undefined;
			if (held !== undefined) return Deferred.await(held);
			const created = Deferred.makeUnsafe<A, E>();
			table.set(key, created as Deferred.Deferred<unknown, unknown>);
			return effect.pipe(
				Effect.onExit((exit) => {
					if (Exit.isFailure(exit)) table.delete(key);
					return Deferred.done(created, exit);
				}),
			);
		});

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
 * The outside-state services of one engine.
 *
 * @internal
 */
export interface Outside {
	/** The source holding a root's git revision: what `GitFacts` answers are kept under, and what a `git` check records. */
	readonly revisionOf: (root: string) => Source<string>;
	/** `GitFacts` for a root: the kit's members, each cached per (root, git revision, trust). */
	readonly gitFor: (root: string) => GitFactsShape;
	/** `DiskFacts`: file reads through the overlay, cached per disk revision. */
	readonly disk: DiskFactsShape;
	/**
	 * Reads the git revision of the repository a root sits in, with the kit: the work tree's physical identity, `HEAD`
	 * and the index file's stamp. `outside` for a root in no work tree. A git that cannot answer (not a refusal) gives a
	 * revision no other read gives, so the next `full` event asks again. A refusal of the repository's own config fails.
	 * Spawns git: the caller runs it on a `full` event only.
	 */
	readonly readGitRevision: (root: string) => Effect.Effect<string, RepositoryConfigRefusedError>;
	/** The change that records a revision read for a root. */
	readonly record: (root: string, revision: string) => Change;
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
	const revisions = facts.sourceFamily<string>("gitRevision", () => "");
	/** Every revision an unanswerable git was given: each is new, so nothing is reused after one. */
	let unavailable = 0;

	const kept = new Map<string, { readonly key: string; readonly table: Table }>();
	const tableOf = (root: string, trust: RepositoryTrustValue): Table => {
		const key = `${facts.current(revisions.get(root))}\0${trust.consumer ? "consumer" : "checkout"}${trust.sealed ? "\0sealed" : ""}`;
		const held = kept.get(root);
		if (held !== undefined && held.key === key) return held.table;
		const table: Table = new Map();
		kept.set(root, { key, table });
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

	const gitFor = (root: string): GitFactsShape => {
		const asked = (key: string, effect: Effect.Effect<unknown, unknown>) =>
			Effect.gen(function* () {
				const trust = yield* RepositoryTrust;
				return yield* memoIn(tableOf(root, trust), key)(effect);
			});
		const members: Record<string, unknown> = {};
		for (const member of GIT_MEMBERS) {
			members[member] = (...args: ReadonlyArray<unknown>) =>
				asked(
					`${member}\0${JSON.stringify(args)}`,
					inBundleRepository(
						Effect.suspend(() => Reflect.apply(git[member], git, args) as Effect.Effect<unknown, unknown>),
					),
				);
		}
		members.locate = (base: string, file: string) => asked(`locate\0${base}\0${file}`, locate(base, file));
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
	const onDisk = <A, E>(key: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
		Effect.suspend(() => memoIn(diskTable(), key)(effect));

	const disk: DiskFactsShape = {
		exists: (target) => onDisk(`exists\0${target}`, fileSystem.exists(target)),
		stat: (target) => onDisk(`stat\0${target}`, fileSystem.stat(target)),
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
				`matches\0${JSON.stringify(pattern)}\0${JSON.stringify(options)}`,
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

	return {
		revisionOf: (root) => revisions.get(root),
		gitFor,
		disk,
		readGitRevision,
		record: (root, revision) => set(revisions.get(root), revision),
		release: (root) => {
			kept.delete(root);
			revisions.remove(root);
		},
	};
};
