import { assert, describe, it } from "@effect/vitest";
import { Git, GitCommandError, TreeIdentity, UnknownRefError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { MemoryFileSystem } from "@effected/memfs";
import { RepositoryConfigRefusedError, asConsumerRepository } from "@okfit/profiles";
import { Effect, FileSystem, Layer, Option, Path } from "effect";
import { makeOutside } from "../../src/checks/outside.js";
import { make as makeFactGraph, set } from "../../src/facts/FactGraph.js";

// The outside-state services: answers cached per revision of their own source. Git answers per repository root and git
// revision (HEAD and the index stamp), disk answers per disk revision, and the git revision is read with the kit.

const ROOT = "/repo/okf";
const OTHER = "/other/okf";
const TREE = TreeIdentity.make({ toplevel: "/repo", commonDir: "/repo/.git" });

/** A mutable HEAD the `Git` double answers `revParse` from. */
const head = { value: "aaaa" };

/** A `Git` double that records every call and answers what the revision read and the derivation reads ask. */
const recorder = GitFixture.recorder();
const gitLayer = recorder.layerTest({
	treeIdentity: () => Effect.succeed(Option.some(TREE)),
	revParse: () => Effect.succeed(head.value),
	gitDir: () => Effect.succeed("/repo/.git"),
	show: (_cwd, ref, path) => Effect.succeed(Option.some(`${ref}:${path}`)),
});

const platform = (seed: Readonly<Record<string, string>> = {}) =>
	Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer, gitLayer);

/** The outside services over a fresh fact graph, with the facts graph disposed when the test ends. */
const outsideOver = Effect.gen(function* () {
	const git = yield* Git;
	const fileSystem = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const facts = makeFactGraph();
	yield* Effect.addFinalizer(() => Effect.sync(() => facts.dispose()));
	const diskRevision = facts.source<number>("diskRevision", 0);
	return { facts, diskRevision, outside: makeOutside({ facts, git, fileSystem, path, diskRevision }) };
});

describe("GitFacts", () => {
	it.effect("two calls of one member at one revision spawn git once, and a moved revision asks again", () =>
		Effect.gen(function* () {
			recorder.clear();
			const { facts, outside } = yield* outsideOver;
			facts.commit([set(outside.revisionOf(ROOT), "r1")]);
			const git = outside.gitFor(ROOT);
			assert.deepStrictEqual(Option.getOrThrow(yield* git.show(ROOT, "HEAD", "a.md")), "HEAD:a.md");
			yield* git.show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 1);
			// Control: the cache is keyed by the arguments, so another path asks again.
			yield* git.show(ROOT, "HEAD", "b.md");
			assert.lengthOf(recorder.callsTo("show"), 2);
			// The git revision moved (HEAD or the index): everything is asked again.
			facts.commit([set(outside.revisionOf(ROOT), "r2")]);
			yield* git.show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 3);
			yield* git.show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 3);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("calls made at once share one spawn", () =>
		Effect.gen(function* () {
			recorder.clear();
			const { facts, outside } = yield* outsideOver;
			facts.commit([set(outside.revisionOf(ROOT), "r1")]);
			const git = outside.gitFor(ROOT);
			const all = yield* Effect.all(
				Array.from({ length: 8 }, () => git.show(ROOT, "HEAD", "a.md")),
				{ concurrency: "unbounded" },
			);
			assert.lengthOf(all, 8);
			assert.lengthOf(recorder.callsTo("show"), 1);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("each root has its own cache", () =>
		Effect.gen(function* () {
			recorder.clear();
			const { facts, outside } = yield* outsideOver;
			facts.commit([set(outside.revisionOf(ROOT), "r1"), set(outside.revisionOf(OTHER), "r1")]);
			yield* outside.gitFor(ROOT).show(ROOT, "HEAD", "a.md");
			yield* outside.gitFor(OTHER).show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 2);
			// Moving one root's revision leaves the other's answers.
			facts.commit([set(outside.revisionOf(ROOT), "r2")]);
			yield* outside.gitFor(OTHER).show(ROOT, "HEAD", "a.md");
			assert.lengthOf(recorder.callsTo("show"), 2);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("a failure is not kept, so a retry asks again", () =>
		Effect.gen(function* () {
			recorder.clear();
			const { facts, outside } = yield* outsideOver;
			facts.commit([set(outside.revisionOf(ROOT), "r1")]);
			const git = outside.gitFor(ROOT);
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
						show: () => Effect.fail(new UnknownRefError({ ref: "HEAD", cwd: ROOT })),
					}),
				),
			),
		),
	);

	it.effect("the trust a scope runs under is part of the key", () =>
		Effect.gen(function* () {
			recorder.clear();
			const { facts, outside } = yield* outsideOver;
			facts.commit([set(outside.revisionOf(ROOT), "r1")]);
			const git = outside.gitFor(ROOT);
			yield* git.show(ROOT, "HEAD", "a.md");
			// The consumer's own repository reads in the kit's pin form: an answer made under the strict form is not reused.
			yield* asConsumerRepository(git.show(ROOT, "HEAD", "a.md"));
			assert.lengthOf(recorder.callsTo("show"), 2);
			yield* asConsumerRepository(git.show(ROOT, "HEAD", "a.md"));
			assert.lengthOf(recorder.callsTo("show"), 2);
		}).pipe(Effect.provide(platform())),
	);

	it.effect("locates a file in the repository by its physical path, and refuses one it cannot prove inside", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			const git = outside.gitFor(ROOT);
			const inside = yield* git.locate("/repo", "/repo/okf/a.md");
			assert.deepStrictEqual(inside, { root: "/repo", path: Option.some("okf/a.md") });
			// A file that is not there cannot be proved inside: containment that cannot be proved is never assumed.
			const missing = yield* git.locate("/repo", "/repo/okf/missing.md");
			assert.deepStrictEqual(missing, { root: "/repo", path: Option.none() });
		}).pipe(Effect.provide(platform({ "/repo/okf/a.md": "a" }))),
	);
});

describe("the git revision", () => {
	it.effect("is read with the kit: it moves with HEAD and with the index, and is stable between", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			const fileSystem = yield* FileSystem.FileSystem;
			head.value = "aaaa";
			const first = yield* outside.readGitRevision(ROOT);
			assert.strictEqual(yield* outside.readGitRevision(ROOT), first);
			head.value = "bbbb";
			const moved = yield* outside.readGitRevision(ROOT);
			assert.notStrictEqual(moved, first);
			// The index file is rewritten (git replaces it on every stage): its stamp moves the revision.
			yield* fileSystem.writeFileString("/repo/.git/index", "a longer index");
			assert.notStrictEqual(yield* outside.readGitRevision(ROOT), moved);
		}).pipe(Effect.provide(platform({ "/repo/.git/index": "i" }))),
	);

	it.effect("names the repository: a bundle in another tree has another revision", () =>
		Effect.gen(function* () {
			const { outside } = yield* outsideOver;
			head.value = "aaaa";
			const here = yield* outside.readGitRevision(ROOT);
			assert.include(here, "/repo");
		}).pipe(Effect.provide(platform({ "/repo/.git/index": "i" }))),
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
			assert.include(unborn, "unborn");
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					MemoryFileSystem.layerWith({}),
					Path.layer,
					recorder.layerTest({
						treeIdentity: () => Effect.succeed(Option.some(TREE)),
						revParse: () => Effect.fail(new UnknownRefError({ ref: "HEAD", cwd: ROOT })),
						gitDir: () => Effect.succeed("/repo/.git"),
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
			facts.commit([set(diskRevision, 1)]);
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
			facts.commit([set(diskRevision, 1)]);
			assert.isTrue(yield* outside.disk.exists("/repo/okf/new.md"));
		}).pipe(Effect.provide(platform(SEED))),
	);
});
