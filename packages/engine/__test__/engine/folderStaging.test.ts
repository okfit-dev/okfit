import { rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option } from "effect";
import type { BundleSet } from "../../src/config/set.js";
import {
	BELL_DIR,
	BELL_PROJECT_WITH_CHECKOUT,
	BELL_TREE,
	BROKEN,
	COLLIDING,
	COLLIDING_TREE,
	PROJECT_TREE,
	ROOT_ALL,
	SHARED_PROJECT_BAD,
	SHARED_PROJECT_GOOD,
	SHARED_PROJECT_TREE,
	SHARED_TREE,
	STAGED_TREE,
	stagedProject,
} from "../fixtures/folders.js";
import {
	added,
	armableGate,
	build,
	changed,
	failedOf,
	folderAt,
	foldersPlatform,
	gatedFolders,
	removed,
	resolvedOf,
	send,
	sourceAt,
	unseenFolders,
} from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";

const names = (set: BundleSet) => set.bundles.map((entry) => entry.name).sort();

/** The checkout's root config, relative to the project. */
const ROOT = "bundles/shared/okfit.toml";

/** The error a rejected file carries for a set that cannot exist: `kit` is declared twice. */
const TWICE = 'bundle name "kit" is declared more than once';

describe("a resolution stages the config files it reads (Decision: a file is accepted only if the set can exist)", () => {
	it.effect("a checkout's root config that makes the set impossible is rejected and the last good set stands", () =>
		withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, ROOT);
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, STAGED_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = Option.getOrThrow(yield* engine.folder(dir));
				assert.deepStrictEqual(names(resolvedOf(before).set), ["kit", "patterns"]);
				assert.strictEqual((yield* sourceAt(engine, root))?.revision, 1);

				// Another repository's content moves: its root config now finds a bundle named like the project's own.
				yield* writeTree(dir, { [ROOT]: ROOT_ALL });
				const outcome = yield* send(engine, [changed(root)]);
				assert.deepStrictEqual(outcome.rejected, [root]);
				assert.deepStrictEqual(outcome.accepted, []);
				assert.strictEqual(outcome.folders.size, 0);
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);

				// The record shows the file where it was, with the reason; the project file is not charged with it.
				const source = yield* sourceAt(engine, root);
				assert.strictEqual(source?.revision, 1);
				const rejection = Option.getOrThrow(source?.rejection ?? Option.none());
				assert.include(rejection.message, TWICE);
				assert.strictEqual(rejection.text, ROOT_ALL);
				assert.isTrue(Option.isNone((yield* sourceAt(engine, project))?.rejection ?? Option.none()));
				assert.strictEqual((yield* sourceAt(engine, project))?.revision, 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a checkout file rejected for the set is judged again, with last good value, when the set can exist", () =>
		withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, ROOT);
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, STAGED_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				yield* writeTree(dir, { [ROOT]: ROOT_ALL });
				yield* send(engine, [changed(root)]);
				assert.isTrue(Option.isSome((yield* sourceAt(engine, root))?.rejection ?? Option.none()));

				// The other side of the collision is fixed; the checkout's own text is not touched again.
				yield* writeTree(dir, { "okfit.toml": stagedProject("own") });
				const outcome = yield* send(engine, [changed(project)]);
				assert.includeMembers([...outcome.accepted], [project, root]);
				assert.include(outcome.decoded, root);
				assert.deepStrictEqual(outcome.rejected, []);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["kit", "own", "patterns"]);
				const source = yield* sourceAt(engine, root);
				assert.strictEqual(source?.revision, 2);
				assert.isTrue(Option.isNone(source?.rejection ?? Option.none()));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a checkout file rejected for the set with no last good value is judged again the same way", () =>
		withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, ROOT);
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, STAGED_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);

				// Deleted and written again in one event: the file has no record, so no last good value, when it is read.
				yield* writeTree(dir, { [ROOT]: ROOT_ALL });
				const first = yield* send(engine, [removed(root), changed(root)]);
				assert.deepStrictEqual(first.rejected, [root]);
				const rejected = yield* sourceAt(engine, root);
				assert.strictEqual(rejected?.revision, 0);
				assert.include(Option.getOrThrow(rejected?.rejection ?? Option.none()).message, TWICE);
				// With nothing to fall back to the set sees the checkout as it sees a root config that failed to decode.
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["kit"]);

				yield* writeTree(dir, { "okfit.toml": stagedProject("own") });
				const second = yield* send(engine, [changed(project)]);
				assert.include(second.accepted, root);
				assert.include(second.decoded, root);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["kit", "own", "patterns"]);
				const source = yield* sourceAt(engine, root);
				assert.strictEqual(source?.revision, 1);
				assert.isTrue(Option.isNone(source?.rejection ?? Option.none()));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a checkout file rejected for its own text is not decoded again while its text stays", () =>
		withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, ROOT);
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, STAGED_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				yield* writeTree(dir, { [ROOT]: BROKEN });
				const first = yield* send(engine, [changed(root)]);
				assert.deepStrictEqual(first.rejected, [root]);
				assert.include(first.decoded, root);

				// A later resolution that reaches the file reads the text it has on record, and judges nothing.
				yield* writeTree(dir, { "okfit.toml": stagedProject("own") });
				const second = yield* send(engine, [changed(project)]);
				assert.include(second.accepted, project);
				assert.notInclude(second.decoded, root);
				assert.deepStrictEqual(second.rejected, []);
				assert.isTrue(Option.isSome((yield* sourceAt(engine, root))?.rejection ?? Option.none()));
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("an own file and a checkout file that are both new are both rejected, and both accepted once fixed", () =>
		withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const root = join(dir, ROOT);
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, { ...STAGED_TREE, "okfit.toml": stagedProject("own") });
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = Option.getOrThrow(yield* engine.folder(dir));
				assert.deepStrictEqual(names(resolvedOf(before).set), ["own", "patterns"]);

				// Either edit alone leaves a set that can exist; together they declare `kit` twice.
				yield* writeTree(dir, { "okfit.toml": stagedProject("kit"), [ROOT]: ROOT_ALL });
				const outcome = yield* send(engine, [changed(project), changed(root)]);
				assert.sameMembers([...outcome.rejected], [project, root]);
				assert.deepStrictEqual(outcome.accepted, []);
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);
				for (const file of [project, root]) {
					const source = yield* sourceAt(engine, file);
					assert.strictEqual(source?.revision, 1);
					assert.isTrue(Option.isSome(source?.rejection ?? Option.none()));
				}

				// The project is put back: its text is new against the rejection on record, the checkout's is judged again.
				yield* writeTree(dir, { "okfit.toml": stagedProject("own") });
				const fixed = yield* send(engine, [changed(project)]);
				assert.includeMembers([...fixed.accepted], [project, root]);
				assert.deepStrictEqual(fixed.rejected, []);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["kit", "own", "patterns"]);
				for (const file of [project, root]) {
					assert.isTrue(Option.isNone((yield* sourceAt(engine, file))?.rejection ?? Option.none()));
				}
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	// KNOWN LIMIT (Decision rule c). The project's new text hides the checkout in the first attempt and fails by itself, so
	// the checkout's new root config is not read until the retry, on the last good project file. There it is read for the
	// first time and is at fault; a third attempt that rejected it would keep the last good set, but the folder fails, as it
	// did before staging. The file the retry alone read is neither recorded nor rejected.
	it.effect(
		"a checkout file first read in the retry that makes the set impossible fails the folder and is not recorded",
		() =>
			withDir("okfit-staging-", (dir) =>
				Effect.gen(function* () {
					const root = join(dir, ROOT);
					const project = join(dir, "okfit.toml");
					yield* writeTree(dir, { ...STAGED_TREE, ...COLLIDING_TREE });
					const engine = yield* build();
					yield* send(engine, [added(folderAt(dir))]);
					assert.strictEqual((yield* sourceAt(engine, root))?.revision, 1);

					yield* writeTree(dir, { "okfit.toml": COLLIDING, [ROOT]: ROOT_ALL });
					const outcome = yield* send(engine, [changed(project), changed(root)]);
					assert.deepStrictEqual(outcome.rejected, [project]);
					assert.strictEqual(outcome.folders.get(dir)?._tag, "Failed");
					assert.strictEqual(failedOf(yield* engine.folder(dir)).error._tag, "BundleSetConfigError");
					// The folder holds no file now, so the root config leaves the record with the set it described.
					assert.isUndefined(yield* sourceAt(engine, root));
					assert.isTrue(Option.isSome((yield* sourceAt(engine, project))?.rejection ?? Option.none()));
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);
});

describe("two folders that read one config file judge it against the record before the event", () => {
	it.effect(
		"two folders that share one bundle config file: a text one set takes and the other cannot use is rejected against the value on record before the event",
		() =>
			withDir("okfit-shared-", (dir) =>
				Effect.gen(function* () {
					const a = join(dir, "a");
					const b = join(dir, "b");
					const root = join(dir, "bundles/shared/okfit.toml");
					yield* writeTree(dir, SHARED_TREE);
					const engine = yield* build();
					yield* send(engine, [added(folderAt(a)), added(folderAt(b))]);
					const beforeA = Option.getOrThrow(yield* engine.folder(a));
					const before = Option.getOrThrow(yield* engine.folder(b));
					assert.deepStrictEqual(names(resolvedOf(beforeA).set), ["own", "patterns"]);
					assert.deepStrictEqual(names(resolvedOf(before).set), ["kit", "patterns"]);

					// `a` can take the new text, `b` would declare `kit` twice: the file is rejected, and `b` keeps its set.
					yield* writeTree(dir, { "bundles/shared/okfit.toml": ROOT_ALL });
					const outcome = yield* send(engine, [changed(root)]);
					assert.deepStrictEqual(outcome.rejected, [root]);
					assert.strictEqual(Option.getOrThrow(yield* engine.folder(b)), before);
					// The folder that took the text keeps the set it made, though the file is rejected: it is judged again next time.
					assert.notStrictEqual(Option.getOrThrow(yield* engine.folder(a)), beforeA);
					assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(a)).set), ["kit", "own", "patterns"]);
					const source = yield* sourceAt(engine, root);
					assert.strictEqual(source?.revision, 1);
					assert.include(Option.getOrThrow(source?.rejection ?? Option.none()).message, TWICE);

					// The next resolution of `b` falls back to the value on record before the event, not to the rejected text.
					const next = yield* send(engine, [changed(root)]);
					assert.isFalse(next.folders.get(b)?._tag === "Failed");
					assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(b)).set), ["kit", "patterns"]);
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("two folders that share one project file: both rejections are kept", () =>
		withDir("okfit-shared-", (dir) =>
			Effect.gen(function* () {
				const b = join(dir, "b");
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, SHARED_PROJECT_TREE);
				const engine = yield* build();
				// The two folders root the one project file at different places, so each finds the collision at its own paths.
				yield* send(engine, [added(folderAt(dir)), added(folderAt(b, { pathArg: Option.some(b) }))]);
				resolvedOf(yield* engine.folder(dir));
				resolvedOf(yield* engine.folder(b));

				yield* writeTree(dir, { "okfit.toml": SHARED_PROJECT_BAD });
				const outcome = yield* send(engine, [changed(project)]);
				assert.deepStrictEqual(outcome.rejected, [project]);
				const rejection = Option.getOrThrow((yield* sourceAt(engine, project))?.rejection ?? Option.none());
				// The first folder's message is the one on record; the second folder's names its own directory.
				// Compared as whole absolute paths: the folder's own directory is `<dir>/okf` and the second folder's `<dir>/b/okf`.
				// A relative fragment such as `b/okf` can also be the tail of a random temp-directory name (`...b` + `/okf`).
				assert.include(rejection.message, `bundles share one directory (${join(dir, "okf")})`);
				assert.notInclude(rejection.message, join(dir, "b", "okf"));
				resolvedOf(yield* engine.folder(dir));
				resolvedOf(yield* engine.folder(b));

				// Positive control: the file put right is accepted once, and clears the rejection for both.
				yield* writeTree(dir, { "okfit.toml": SHARED_PROJECT_GOOD });
				const fixed = yield* send(engine, [changed(project)]);
				assert.deepStrictEqual(fixed.accepted, [project]);
				assert.deepStrictEqual(fixed.rejected, []);
				const source = yield* sourceAt(engine, project);
				assert.isTrue(Option.isNone(source?.rejection ?? Option.none()));
				assert.strictEqual(source?.revision, 2);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});

describe("a resolution that does not finish leaves the record and the next event's lists clean", () => {
	const KIT = "bundles/shared/kit/okfit.toml";
	const PATTERNS = "bundles/shared/patterns/okfit.toml";
	const EDITED = '[bundle]\npath = "."\nprofile = "none"\n\n[lint]\nbroken_links = "off"\n';

	it.live("an interrupted resolution records and reports nothing", () => {
		const { gate, arm, disarm } = armableGate();
		return withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const kit = join(dir, KIT);
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				assert.strictEqual((yield* sourceAt(engine, kit))?.revision, 1);

				// The resolution reads and decodes the kit file, then waits at the next bundle file's read, and is interrupted there.
				yield* writeTree(dir, { [KIT]: EDITED });
				arm(join(dir, PATTERNS));
				const fiber = yield* Effect.forkChild(send(engine, [changed(kit)]));
				yield* Deferred.await(gate.arrived);
				yield* Fiber.interrupt(fiber);
				disarm();

				assert.strictEqual((yield* sourceAt(engine, kit))?.revision, 1);
				// The next event touches no config file of the folder: it has nothing of the interrupted one to report.
				const next = yield* send(engine, [changed(join(dir, "okfit.toml"))]);
				assert.deepStrictEqual(next.accepted, []);
				assert.deepStrictEqual(next.rejected, []);
				assert.deepStrictEqual(next.decoded, []);
				assert.strictEqual((yield* sourceAt(engine, kit))?.revision, 1);

				// Positive control: the edit is judged, and reported, by the event that reads it.
				const again = yield* send(engine, [changed(kit)]);
				assert.deepStrictEqual(again.accepted, [kit]);
				assert.include(again.decoded, kit);
				assert.strictEqual((yield* sourceAt(engine, kit))?.revision, 2);
			}),
		).pipe(Effect.provide(gatedFolders(gate)));
	});

	it.live("an interrupted ConfigRemoved leaves the record", () => {
		const { gate, arm, disarm } = armableGate();
		return withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const kit = join(dir, KIT);
				yield* writeTree(dir, PROJECT_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = Option.getOrThrow(yield* engine.folder(dir));
				assert.strictEqual((yield* sourceAt(engine, kit))?.revision, 1);

				// The file is gone from the disk; the resolution waits at the next bundle file's read, and is interrupted there.
				yield* Effect.promise(() => rm(kit));
				arm(join(dir, PATTERNS));
				const fiber = yield* Effect.forkChild(send(engine, [removed(kit)]));
				yield* Deferred.await(gate.arrived);
				yield* Fiber.interrupt(fiber);
				disarm();

				assert.strictEqual((yield* sourceAt(engine, kit))?.revision, 1);
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);
				// The next commit that moves nothing publishes the record as it is: the interrupted event removed nothing from it.
				const idle = yield* send(engine, [changed(join(dir, "okfit.toml"))]);
				assert.strictEqual(idle.folders.size, 0);
				assert.strictEqual((yield* sourceAt(engine, kit))?.revision, 1);
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);

				// Positive control: the event that is not interrupted removes the record.
				const again = yield* send(engine, [removed(kit)]);
				assert.isUndefined(yield* sourceAt(engine, kit));
				assert.strictEqual(again.folders.size, 1);
			}),
		).pipe(Effect.provide(gatedFolders(gate)));
	});

	it.effect("a read that fails part-way through the set leaves the files it had decoded unrecorded", () => {
		const blocked = new Set<string>();
		return withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				// `mine` is the consumer's own, so a path to it that cannot be looked at is the resolution's failure, after the
				// checkout's root config was read.
				const first = join(dir, ROOT);
				yield* writeTree(dir, {
					...STAGED_TREE,
					"okfit.toml": `${stagedProject("own")}\n[bundles.mine]\npath = "mine"\n`,
					"mine/okfit.toml": STAGED_TREE["bundles/shared/kit/okfit.toml"] ?? "",
				});
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				const before = Option.getOrThrow(yield* engine.folder(dir));
				assert.strictEqual((yield* sourceAt(engine, first))?.revision, 1);

				yield* writeTree(dir, { [ROOT]: `# edited\n${STAGED_TREE[ROOT]}` });
				blocked.add(join(dir, "mine"));
				const failed = yield* send(engine, [changed(first)]);
				assert.strictEqual(failed.folders.size, 0);
				assert.deepStrictEqual(failed.accepted, []);
				assert.deepStrictEqual(failed.rejected, []);
				assert.deepStrictEqual(failed.decoded, []);
				assert.strictEqual(Option.getOrThrow(yield* engine.folder(dir)), before);
				// The record did not move ahead of the folder's set.
				assert.strictEqual((yield* sourceAt(engine, first))?.revision, 1);

				// Positive control: with the read healthy the same event takes the edit.
				blocked.clear();
				const healed = yield* send(engine, [changed(first)]);
				assert.deepStrictEqual(healed.accepted, [first]);
				assert.include(healed.decoded, first);
				assert.strictEqual((yield* sourceAt(engine, first))?.revision, 2);
			}),
		).pipe(Effect.provide(unseenFolders(blocked)));
	});
});

describe("the message of a rejection quotes another repository's directory names", () => {
	it.effect("the project file's rejection carries a control character from a directory inside a checkout", () =>
		withDir("okfit-staging-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "okfit.toml");
				yield* writeTree(dir, BELL_TREE);
				const engine = yield* build();
				yield* send(engine, [added(folderAt(dir))]);
				assert.deepStrictEqual(names(resolvedOf(yield* engine.folder(dir)).set), ["own"]);

				// The project file now declares the checkout, whose discovery nests one bundle in another.
				yield* writeTree(dir, { "okfit.toml": BELL_PROJECT_WITH_CHECKOUT });
				const outcome = yield* send(engine, [changed(project)]);
				assert.deepStrictEqual(outcome.rejected, [project]);
				const rejection = Option.getOrThrow((yield* sourceAt(engine, project))?.rejection ?? Option.none());
				// Non-vacuity: the set is the nested one (a rejection for another reason would not name a path).
				assert.include(rejection.message, "bundles may not be nested");
				// The premise of the docs: the project's own file carries text that is another repository's.
				assert.include(rejection.message, BELL_DIR);
				assert.include(rejection.message, "\u0007");
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});
