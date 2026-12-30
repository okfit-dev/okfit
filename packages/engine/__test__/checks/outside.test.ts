import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import { Git, GitCommandError, GitIndexStamp, GitStamp, TreeIdentity, UnknownRefError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { GlobPattern, GlobPatternOptions } from "@effected/glob";
import { MemoryFileSystem } from "@effected/memfs";
import type { Deferred } from "effect";
import { Effect, Exit, Fiber, FileSystem, Layer, Option, Path } from "effect";
import { Digest } from "effect/crypto";
import type { GitUsage } from "../../src/checks/outside.js";
import { makeOutside, memoIn } from "../../src/checks/outside.js";
import { RepositoryConfigRefusedError, asConsumerRepository } from "../../src/provenance/RepositoryGit.js";

// The outside-state services: answers cached per revision of their own source. Git answers per repository root and git
// revision (HEAD and the index stamp), disk answers per disk revision, and the git revision is read with the kit.

const ROOT = "/repo/okf";
const OTHER = "/other/okf";
const TREE = TreeIdentity.make({ toplevel: "/repo", commonDir: "/repo/.git" });

/** A mutable HEAD and index size the `Git` double answers `stamp` from. */
const head = { value: "aaaa" };
const index = { size: 1n };
const stamp = () =>
	Effect.sync(() => GitStamp.make({ head: head.value, index: GitIndexStamp.make({ size: index.size }) }));

/** A `Git` double that records every call and answers what the revision read and the derivation reads ask. */
const recorder = GitFixture.recorder();
const gitLayer = recorder.layerTest({
	treeIdentity: () => Effect.succeed(Option.some(TREE)),
	stamp,
	show: (_cwd, ref, path) => Effect.succeed(Option.some(`${ref}:${path}`)),
});

const platform = (seed: Readonly<Record<string, string>> = {}) =>
	Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer, gitLayer);

/** The outside services over a fresh fact graph, with the facts graph disposed when the test ends. */
const outsideOver = Effect.gen(function* () {
	const git = yield* Git;
	const fileSystem = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const facts = FactGraph.make();
	yield* Effect.addFinalizer(() => Effect.sync(() => facts.dispose()));
	const diskRevision = facts.source<number>("diskRevision", 0);
	const outside = makeOutside({
		facts,
		git,
		fileSystem,
		digest: yield* Effect.provide(Digest.Digest, NodeCrypto.layerDigest),
		path,
		diskRevision,
	});
	/** The next `full` event: the git revision is read afresh at the next ask. */
	const nextEvent = (root: string) => outside.begin(root);
	return { facts, diskRevision, outside, nextEvent, usage: (): GitUsage => ({ revision: undefined }) };
});

/** Git doubles beside a memfs: what a counting test of the cached members needs, with the revision answers the read asks. */
const revisionAnswers = {
	treeIdentity: () => Effect.succeed(Option.some(TREE)),
	stamp,
};

describe("GitFacts", () => {
	it.effect("two calls of one member at one revision spawn git once, and a moved revision asks again", () =>
		Effect.gen(function* () {
			recorder.clear();
			head.value = "aaaa";
			const { outside, nextEvent, usage } = yield* outsideOver;
			const git = outside.gitFor(ROOT, usage());
			assert.deepStrictEqual(Option.getOrThrow(yield* git.show(ROOT, "HEAD", "a.md")), "HEAD:a.md");
			yield* git.show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 1);
			// Control: the cache is keyed by the arguments, so another path asks again.
			yield* git.show(ROOT, "HEAD", "b.md");
			assert.lengthOf(recorder.callsTo("show"), 2);
			// A later event whose revision is the same keeps the answers, and the revision is read once per event.
			nextEvent(ROOT);
			yield* git.show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 2);
			// HEAD moved: everything is asked again.
			head.value = "bbbb";
			nextEvent(ROOT);
			yield* git.show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 3);
			yield* git.show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 3);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("the revision is read when git is first asked, once per event, and not before", () =>
		Effect.gen(function* () {
			recorder.clear();
			head.value = "aaaa";
			const { outside, nextEvent } = yield* outsideOver;
			// Starting an event spawns nothing: a bundle nothing asks git about costs none.
			nextEvent(ROOT);
			assert.lengthOf(recorder.calls, 0);
			assert.isUndefined(outside.peek(ROOT));
			const noted: GitUsage = { revision: undefined };
			const git = outside.gitFor(ROOT, noted);
			yield* git.show(ROOT, "HEAD", "a.md");
			yield* git.show(ROOT, "HEAD", "b.md");
			assert.lengthOf(recorder.callsTo("stamp"), 1);
			assert.isDefined(noted.revision);
			assert.strictEqual(outside.peek(ROOT), noted.revision);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("calls made at once share one spawn", () =>
		Effect.gen(function* () {
			recorder.clear();
			head.value = "aaaa";
			const { outside, usage } = yield* outsideOver;
			const git = outside.gitFor(ROOT, usage());
			const all = yield* Effect.all(
				Array.from({ length: 8 }, () => git.show(ROOT, "HEAD", "a.md")),
				{ concurrency: "unbounded" },
			);
			assert.lengthOf(all, 8);
			assert.lengthOf(recorder.callsTo("show"), 1);
			assert.lengthOf(recorder.callsTo("stamp"), 1);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("each root has its own cache", () =>
		Effect.gen(function* () {
			recorder.clear();
			head.value = "aaaa";
			const { outside, nextEvent, usage } = yield* outsideOver;
			yield* outside.gitFor(ROOT, usage()).show(ROOT, "HEAD", "a.md");
			yield* outside.gitFor(OTHER, usage()).show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 2);
			// A new event and a moved HEAD for one root only: the other has not read its revision again.
			head.value = "bbbb";
			nextEvent(ROOT);
			yield* outside.gitFor(OTHER, usage()).show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 2);
			yield* outside.gitFor(ROOT, usage()).show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 3);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("a failure is not kept, so a retry asks again", () =>
		Effect.gen(function* () {
			recorder.clear();
			const { outside, usage } = yield* outsideOver;
			const git = outside.gitFor(ROOT, usage());
			const failing = yield* Effect.flip(git.show(ROOT, "HEAD", "missing.md"));
			assert.instanceOf(failing, UnknownRefError);
			yield* Effect.flip(git.show(ROOT, "HEAD", "missing.md"));
			assert.lengthOf(recorder.callsTo("show"), 2);
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					MemoryFileSystem.layerWith({}),
					Path.layer,
					recorder.layerTest({
						...revisionAnswers,
						show: () => Effect.fail(new UnknownRefError({ ref: "HEAD", cwd: ROOT })),
					}),
				),
			),
		),
	);

	it.effect("the trust a scope runs under is part of the key", () =>
		Effect.gen(function* () {
			recorder.clear();
			head.value = "aaaa";
			const { outside, usage } = yield* outsideOver;
			const git = outside.gitFor(ROOT, usage());
			yield* git.show(ROOT, "HEAD", "a.md");
			// The consumer's own repository reads in the kit's pin form: an answer made under the strict form is not reused.
			yield* asConsumerRepository(git.show(ROOT, "HEAD", "a.md"));
			assert.lengthOf(recorder.callsTo("show"), 2);
			yield* asConsumerRepository(git.show(ROOT, "HEAD", "a.md"));
			assert.lengthOf(recorder.callsTo("show"), 2);
		}).pipe(Effect.provide(platform())),
	);

	describe("what the work tree holds is kept per disk revision too", () => {
		/** The untracked paths the double answers now: a test adds one the way a file is created, with HEAD and the index as they were. */
		const untracked: Array<string> = [];
		const worktreeGit = recorder.layerTest({
			...revisionAnswers,
			untrackedFiles: () => Effect.sync(() => [...untracked]),
			ignoredFiles: () => Effect.succeed([]),
			checkIgnore: () => Effect.succeed([]),
			submoduleStatus: () => Effect.succeed([]),
			lsFiles: () => Effect.succeed([]),
			show: (_cwd, ref, path) => Effect.succeed(Option.some(`${ref}:${path}`)),
		});
		const worktreePlatform = Layer.mergeAll(MemoryFileSystem.layerWith({}), Path.layer, worktreeGit);

		it.effect("a file created with HEAD and the index unchanged is seen by the next full event, not before", () =>
			Effect.gen(function* () {
				recorder.clear();
				untracked.length = 0;
				head.value = "aaaa";
				const { facts, diskRevision, outside, nextEvent, usage } = yield* outsideOver;
				const git = outside.gitFor(ROOT, usage());
				assert.deepStrictEqual(yield* git.untrackedFiles(ROOT), []);
				untracked.push("okf/new.md");
				// Same event: the answer made before the file was created stands.
				assert.deepStrictEqual(yield* git.untrackedFiles(ROOT), []);
				assert.lengthOf(recorder.callsTo("untrackedFiles"), 1);
				// A `full` event moves the disk revision and starts a new event; the git revision is what it was.
				facts.commit([FactGraph.set(diskRevision, 1)]);
				nextEvent(ROOT);
				assert.deepStrictEqual(yield* git.untrackedFiles(ROOT), ["okf/new.md"]);
				assert.lengthOf(recorder.callsTo("untrackedFiles"), 2);
				assert.lengthOf(recorder.callsTo("stamp"), 2);
			}).pipe(Effect.provide(worktreePlatform)),
		);

		it.effect(
			"every member that reads the work tree asks again, and the ones that read history or the index do not",
			() =>
				Effect.gen(function* () {
					recorder.clear();
					head.value = "aaaa";
					const sha = "0123456789abcdef0123456789abcdef01234567";
					const { facts, diskRevision, outside, nextEvent, usage } = yield* outsideOver;
					const git = outside.gitFor(ROOT, usage());
					const ask = () =>
						Effect.all([
							git.untrackedFiles(ROOT),
							git.ignoredFiles(ROOT),
							git.checkIgnore(ROOT, ["a"]),
							git.submoduleStatus(ROOT),
							git.show(ROOT, "main", "a.md"),
							git.lsFiles(ROOT),
							git.show(ROOT, "HEAD", "a.md"),
							git.show(ROOT, sha, "a.md"),
						]);
					yield* ask();
					facts.commit([FactGraph.set(diskRevision, 1)]);
					nextEvent(ROOT);
					yield* ask();
					for (const member of ["untrackedFiles", "ignoredFiles", "checkIgnore", "submoduleStatus"] as const)
						assert.lengthOf(recorder.callsTo(member), 2, member);
					// `show` is asked twice for the branch, and once each for HEAD and the commit id.
					assert.lengthOf(recorder.callsTo("show"), 2 + 1 + 1);
					assert.lengthOf(recorder.callsTo("lsFiles"), 1);
				}).pipe(Effect.provide(worktreePlatform)),
		);
	});

	it.effect("locates a file in the repository by its physical path, and refuses one it cannot prove inside", () =>
		Effect.gen(function* () {
			const { outside, usage } = yield* outsideOver;
			const git = outside.gitFor(ROOT, usage());
			const inside = yield* git.locate("/repo", "/repo/okf/a.md");
			assert.deepStrictEqual(inside, { root: "/repo", path: Option.some("okf/a.md") });
			// A file that is not there cannot be proved inside: containment that cannot be proved is never assumed.
			const missing = yield* git.locate("/repo", "/repo/okf/missing.md");
			assert.deepStrictEqual(missing, { root: "/repo", path: Option.none() });
		}).pipe(Effect.provide(platform({ "/repo/okf/a.md": "a" }))),
	);

	it.effect("the containment proof is a file system fact: kept per disk revision, and asks no git", () =>
		Effect.gen(function* () {
			recorder.clear();
			const { facts, diskRevision, outside, usage } = yield* outsideOver;
			const fileSystem = yield* FileSystem.FileSystem;
			const noted = usage();
			const git = outside.gitFor(ROOT, noted);
			assert.deepStrictEqual((yield* git.locate("/repo", "/repo/okf/new.md")).path, Option.none());
			yield* fileSystem.writeFileString("/repo/okf/new.md", "n");
			assert.deepStrictEqual((yield* git.locate("/repo", "/repo/okf/new.md")).path, Option.none());
			facts.commit([FactGraph.set(diskRevision, 1)]);
			assert.deepStrictEqual((yield* git.locate("/repo", "/repo/okf/new.md")).path, Option.some("okf/new.md"));
			assert.lengthOf(recorder.calls, 0);
			assert.isUndefined(noted.revision);
		}).pipe(Effect.provide(platform({ "/repo/okf/a.md": "a" }))),
	);
});

describe("the git revision", () => {
	it.effect("is read with the kit: it moves with HEAD and with the index, and is stable between", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			head.value = "aaaa";
			index.size = 1n;
			const first = yield* outside.readGitRevision(ROOT);
			assert.strictEqual(yield* outside.readGitRevision(ROOT), first);
			head.value = "bbbb";
			const moved = yield* outside.readGitRevision(ROOT);
			assert.notStrictEqual(moved, first);
			// The index file is rewritten (git replaces it on every stage): its stamp moves the revision.
			index.size = 2n;
			assert.notStrictEqual(yield* outside.readGitRevision(ROOT), moved);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("names the repository: a bundle in another tree has another revision", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			head.value = "aaaa";
			const here = yield* outside.readGitRevision(ROOT);
			assert.include(here, "/repo");
		}).pipe(Effect.provide(platform())),
	);

	it.effect("stamps the repository with the options that located it", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			recorder.clear();
			yield* outside.readGitRevision(ROOT);
			// Located from the directory alone, so a hook's exported GIT_DIR must not choose what is stamped.
			assert.deepStrictEqual(recorder.callsTo("stamp"), [[ROOT, { ignoreRepositoryEnv: true }]]);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("stamps with the environment when only the environment locates the repository", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			recorder.clear();
			yield* outside.readGitRevision(ROOT);
			assert.deepStrictEqual(recorder.callsTo("stamp"), [[ROOT, {}]]);
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					MemoryFileSystem.layerWith({}),
					Path.layer,
					recorder.layerTest({
						treeIdentity: (_cwd, options) =>
							Effect.succeed(options?.ignoreRepositoryEnv === true ? Option.none() : Option.some(TREE)),
						stamp,
					}),
				),
			),
		),
	);

	it.effect("outside a work tree it is one constant, and a repository with no commit has its own", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			const first = yield* outside.readGitRevision(ROOT);
			assert.strictEqual(yield* outside.readGitRevision(ROOT), first);
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					MemoryFileSystem.layerWith({}),
					Path.layer,
					recorder.layerTest({ treeIdentity: () => Effect.succeed(Option.none()) }),
				),
			),
		),
	);

	it.effect("a repository with an unborn HEAD still has a revision", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			const unborn = yield* outside.readGitRevision(ROOT);
			assert.include(unborn, "/repo");
			assert.notInclude(unborn, "unavailable");
			// Stable while nothing is committed, so answers made before the first commit are kept.
			assert.strictEqual(yield* outside.readGitRevision(ROOT), unborn);
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					MemoryFileSystem.layerWith({}),
					Path.layer,
					recorder.layerTest({
						treeIdentity: () => Effect.succeed(Option.some(TREE)),
						stamp: () => Effect.succeed(GitStamp.make({ ref: "refs/heads/main" })),
					}),
				),
			),
		),
	);

	it.effect("a git that cannot answer gives a revision no other read gives, so the next full event asks again", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			const first = yield* outside.readGitRevision(ROOT);
			const second = yield* outside.readGitRevision(ROOT);
			assert.notStrictEqual(first, second);
			assert.include(first, "unavailable");
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					MemoryFileSystem.layerWith({}),
					Path.layer,
					recorder.layerTest({
						treeIdentity: () =>
							Effect.fail(new GitCommandError({ args: ["rev-parse"], cwd: ROOT, stderr: "boom", kind: "failed" })),
					}),
				),
			),
		),
	);

	it.effect("a refused repository config is a refusal, never a revision", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			const refused = yield* Effect.flip(outside.readGitRevision(ROOT));
			assert.instanceOf(refused, RepositoryConfigRefusedError);
			assert.deepStrictEqual(refused.keys, ["core.fsmonitor"]);
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					MemoryFileSystem.layerWith({}),
					Path.layer,
					recorder.layerTest({
						treeIdentity: () =>
							Effect.fail(
								new GitCommandError({
									args: ["rev-parse"],
									cwd: ROOT,
									stderr: "",
									kind: "refused",
									reason: "repository-config",
									keys: ["core.fsmonitor"],
								}),
							),
					}),
				),
			),
		),
	);
});

describe("DiskFacts", () => {
	const SEED = { "/repo/okf/a.md": "a", "/repo/okf/b.md": "b" };

	/** The memfs with every `exists` call counted. */
	const counting = (counter: { exists: number }) =>
		Layer.effect(
			FileSystem.FileSystem,
			Effect.gen(function* () {
				const inner = yield* FileSystem.FileSystem;
				const counted: FileSystem.FileSystem = {
					...inner,
					exists: (path) =>
						Effect.suspend(() => {
							counter.exists += 1;
							return inner.exists(path);
						}),
				};
				return counted;
			}),
		).pipe(Layer.provide(MemoryFileSystem.layerWith(SEED)));

	it.effect("answers from the overlay file system, once per disk revision", () => {
		const counter = { exists: 0 };
		return Effect.gen(function* () {
			const { facts, diskRevision, outside } = yield* outsideOver;
			assert.isTrue(yield* outside.disk.exists("/repo/okf/a.md"));
			assert.isFalse(yield* outside.disk.exists("/repo/okf/missing.md"));
			assert.isTrue(yield* outside.disk.exists("/repo/okf/a.md"));
			assert.strictEqual(counter.exists, 2);
			// A full event moves the disk revision: the same question is asked of the disk again.
			facts.commit([FactGraph.set(diskRevision, 1)]);
			assert.isTrue(yield* outside.disk.exists("/repo/okf/a.md"));
			assert.strictEqual(counter.exists, 3);
			const stat = yield* outside.disk.stat("/repo/okf/a.md");
			assert.strictEqual(stat.type, "File");
			assert.strictEqual(yield* outside.disk.realPath("/repo/okf/a.md"), "/repo/okf/a.md");
		}).pipe(Effect.provide(Layer.mergeAll(counting(counter), Path.layer, gitLayer)));
	});

	it.effect("a file that changes between revisions is read as it is now", () =>
		Effect.gen(function* () {
			const { facts, diskRevision, outside } = yield* outsideOver;
			const fileSystem = yield* FileSystem.FileSystem;
			assert.isFalse(yield* outside.disk.exists("/repo/okf/new.md"));
			yield* fileSystem.writeFileString("/repo/okf/new.md", "n");
			// Same revision: the answer made before the write stands.
			assert.isFalse(yield* outside.disk.exists("/repo/okf/new.md"));
			facts.commit([FactGraph.set(diskRevision, 1)]);
			assert.isTrue(yield* outside.disk.exists("/repo/okf/new.md"));
		}).pipe(Effect.provide(platform(SEED))),
	);

	it.effect(
		"lstat does not follow a link and confinedReal keeps a candidate inside its base, each kept per disk revision",
		() =>
			Effect.gen(function* () {
				const { facts, diskRevision, outside } = yield* outsideOver;
				const fileSystem = yield* FileSystem.FileSystem;
				assert.strictEqual((yield* outside.disk.lstat("/repo/okf/a.md")).type, "File");
				const inside = yield* outside.disk.confinedReal("/repo/okf", "/repo/okf/a.md");
				assert.deepStrictEqual(inside, Option.some("/repo/okf/a.md"));
				// Control: a candidate that leaves the base is no answer, and so is a base that does not exist.
				assert.deepStrictEqual(yield* outside.disk.confinedReal("/repo/okf", "/repo/other.md"), Option.none());
				assert.deepStrictEqual(yield* outside.disk.confinedReal("/repo/nowhere", "/repo/nowhere/a.md"), Option.none());
				// A candidate that does not exist yet is contained when its real ancestor is.
				assert.deepStrictEqual(
					yield* outside.disk.confinedReal("/repo/okf", "/repo/okf/later.md"),
					Option.some("/repo/okf/later.md"),
				);
				yield* fileSystem.symlink("/repo/other.md", "/repo/okf/link.md");
				facts.commit([FactGraph.set(diskRevision, 1)]);
				assert.strictEqual((yield* outside.disk.lstat("/repo/okf/link.md")).type, "SymbolicLink");
				assert.deepStrictEqual(yield* outside.disk.confinedReal("/repo/okf", "/repo/okf/link.md"), Option.none());
			}).pipe(Effect.provide(platform({ ...SEED, "/repo/other.md": "o" }))),
	);

	it.effect("a digest is read once per disk revision, however many ask", () =>
		Effect.gen(function* () {
			const { facts, diskRevision, outside } = yield* outsideOver;
			const fileSystem = yield* FileSystem.FileSystem;
			const before = yield* outside.disk.digest("/repo", "/repo/okf/a.md");
			yield* fileSystem.writeFileString("/repo/okf/a.md", "changed");
			assert.deepStrictEqual(yield* outside.disk.digest("/repo", "/repo/okf/a.md"), before);
			facts.commit([FactGraph.set(diskRevision, 1)]);
			assert.notDeepEqual(yield* outside.disk.digest("/repo", "/repo/okf/a.md"), before);
		}).pipe(Effect.provide(platform(SEED))),
	);

	it.effect("a pattern is kept with its options: the same source with and without dot are two questions", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			const plain = GlobPattern.compileResult("*.md");
			const dotted = GlobPattern.compileResult("*.md", GlobPatternOptions.make({ dot: true }));
			if (plain._tag !== "Success" || dotted._tag !== "Success") return assert.fail("the patterns compile");
			const options = { cwd: "/repo/okf" };
			// Asked in this order, so a cache keyed on the source alone would answer the second from the first.
			assert.deepStrictEqual([...(yield* outside.disk.matches(plain.success, options))].sort(), ["a.md"]);
			assert.deepStrictEqual([...(yield* outside.disk.matches(dotted.success, options))].sort(), [".x.md", "a.md"]);
			// Control: the same pattern again is the same answer.
			assert.deepStrictEqual([...(yield* outside.disk.matches(plain.success, options))].sort(), ["a.md"]);
		}).pipe(Effect.provide(platform({ "/repo/okf/a.md": "a", "/repo/okf/.x.md": "x" }))),
	);
});

describe("memoIn", () => {
	/** A table that interrupts the fiber asking the moment the entry is set: the gap an interruption can fall into. */
	const interruptingTable = () => {
		const table = new Map<string, Deferred.Deferred<unknown, unknown>>();
		const set = table.set.bind(table);
		table.set = (key, value) => {
			Fiber.getCurrent()?.interruptUnsafe();
			return set(key, value);
		};
		return table;
	};

	it.effect("an ask interrupted as it registers leaves no entry that later askers would wait on", () =>
		Effect.gen(function* () {
			const table = interruptingTable();
			// The ask runs in a fiber of its own: the table interrupts whichever fiber is asking.
			const asker = yield* Effect.forkChild(Effect.suspend(() => memoIn(table, "k")(Effect.succeed(1))));
			const exit = yield* Fiber.await(asker);
			assert.isTrue(Exit.isFailure(exit) && Exit.hasInterrupts(exit));
			// A failure is not kept, and neither is an interrupted ask: the next asker runs the question itself.
			assert.isFalse(table.has("k"));
			table.set = Map.prototype.set.bind(table);
			assert.strictEqual(yield* memoIn(table, "k")(Effect.succeed(2)), 2);
		}),
	);

	it.effect("a second asker gets the first's answer, and a failure is not kept", () =>
		Effect.gen(function* () {
			const table = new Map<string, Deferred.Deferred<unknown, unknown>>();
			let runs = 0;
			const ask = memoIn(table, "k")(Effect.sync(() => ++runs));
			assert.strictEqual(yield* ask, 1);
			assert.strictEqual(yield* ask, 1);
			assert.strictEqual(runs, 1);
			const failing = memoIn(table, "bad")(Effect.fail("no"));
			assert.strictEqual(yield* Effect.flip(failing), "no");
			assert.isFalse(table.has("bad"));
		}),
	);
});
