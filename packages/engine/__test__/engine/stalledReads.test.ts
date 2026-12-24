import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import type { EngineFolderServices } from "../../src/engine/Engine.js";
import { makeForFolders } from "../../src/engine/Engine.js";
import { PROJECT, PROJECT_TREE } from "../fixtures/folders.js";
import { NO_GIT_CHECKS } from "../utils/engine.js";
import { macrotask } from "../utils/factGraph.js";
import type { FoldersEngine } from "../utils/folders.js";
import {
	added,
	changed,
	failedOf,
	folderAt,
	foldersPlatform,
	removed,
	resolvedOf,
	send,
	sourceAt,
} from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";

const LIMIT = "10 seconds";

const EDITED = PROJECT.replace('broken_links = "error"', 'broken_links = "off"');

const counted = <A, E, R>(call: Effect.Effect<A, E, R>, count: { busy: number }): Effect.Effect<A, E, R> =>
	Effect.suspend(() => {
		count.busy++;
		return Effect.ensuring(
			call,
			Effect.sync(() => void count.busy--),
		);
	});

/** `fs` with every call that answers an effect counted in `count.busy` while it is under way. */
const counting = (fs: FileSystem.FileSystem, count: { busy: number }): FileSystem.FileSystem =>
	Object.fromEntries(
		Object.entries(fs).map(([name, member]) => [
			name,
			typeof member !== "function"
				? member
				: (...args: ReadonlyArray<unknown>) => {
						const call = (member as (...args: ReadonlyArray<unknown>) => unknown)(...args);
						return Effect.isEffect(call) ? counted(call, count) : call;
					},
		]),
	) as unknown as FileSystem.FileSystem;

/**
 * Files whose reads do not answer while `armed`. No interrupt reaches one either, as none reaches a call the operating
 * system is in: only `release` ends it. `begun` counts them and `over` those that ended.
 * `busy` is how many other calls are under way.
 */
const makeStall = (...paths: ReadonlyArray<string>) => {
	const stall = {
		armed: false,
		begun: 0,
		over: 0,
		busy: 0,
		arrived: Deferred.makeUnsafe<void>(),
		release: Deferred.makeUnsafe<void>(),
	};
	const layer = Layer.provideMerge(
		Layer.effect(
			FileSystem.FileSystem,
			Effect.map(
				FileSystem.FileSystem,
				(fs): FileSystem.FileSystem => ({
					...counting(fs, stall),
					readFileString: (file, encoding) =>
						Effect.suspend(() => {
							const read = counted(fs.readFileString(file, encoding), stall);
							if (!stall.armed || !paths.includes(file)) return read;
							stall.begun++;
							return Effect.uninterruptible(
								Deferred.succeed(stall.arrived, undefined).pipe(
									Effect.andThen(Deferred.await(stall.release)),
									Effect.andThen(read),
									Effect.ensuring(Effect.sync(() => void stall.over++)),
								),
							);
						}),
				}),
			),
		),
		foldersPlatform,
	);
	return { stall, layer };
};

const build = (onLateReadEnd?: () => void) =>
	makeForFolders({
		disabledChecks: NO_GIT_CHECKS,
		configReadLimit: LIMIT,
		...(onLateReadEnd === undefined ? {} : { onLateReadEnd }),
	});

/** Node's own I/O pool has four threads: a fifth read waits for one of them. */
const POOL = 4;

/** Lets every callback and fiber that is ready run, many times over; waits on no clock. */
const turns = Effect.gen(function* () {
	for (let turn = 0; turn < 20; turn++) yield* Effect.promise(macrotask);
});

type Stall = ReturnType<typeof makeStall>["stall"];

/** Waits until nothing reads but what is stalled: no other call is under way, many turns in a row. */
const quiet = (stall: Stall) =>
	Effect.gen(function* () {
		for (let still = 0; still < 20; still = stall.busy === 0 ? still + 1 : 0) yield* Effect.promise(macrotask);
	});

/** Sends `changes`, and once a read has stalled lets the clock pass the limit, one time. */
const sendPastLimit = (engine: FoldersEngine, stall: Stall, changes: Parameters<typeof send>[1]) =>
	Effect.gen(function* () {
		const sending = yield* Effect.forkChild(send(engine, changes), { startImmediately: true });
		yield* Deferred.await(stall.arrived);
		yield* quiet(stall);
		assert.isUndefined(sending.pollUnsafe(), "control: the event waits for the read");
		yield* TestClock.adjust(LIMIT);
		return yield* Fiber.join(sending);
	});

/** Two projects, `a` and `b`, in one directory, and the project file of `a` made to stall once armed. */
const twoProjects = <A, E>(
	body: (at: {
		readonly a: string;
		readonly b: string;
		readonly file: string;
		readonly stall: Stall;
	}) => Effect.Effect<A, E, EngineFolderServices>,
) =>
	withDir("okfit-stalled-", (dir) => {
		const [a, b] = [join(dir, "a"), join(dir, "b")];
		const file = join(a, "okfit.toml");
		const { stall, layer } = makeStall(file);
		return Effect.gen(function* () {
			yield* writeTree(a, PROJECT_TREE);
			yield* writeTree(b, PROJECT_TREE);
			return yield* body({ a, b, file, stall });
		}).pipe(Effect.provide(layer));
	});

describe("a folder whose config read does not answer", () => {
	it.effect("fails when it was never resolved, and the other folders go on", () =>
		twoProjects(({ a, b, stall }) =>
			Effect.gen(function* () {
				const engine = yield* build();
				stall.armed = true;
				const outcome = yield* sendPastLimit(engine, stall, [added(folderAt(a)), added(folderAt(b))]);
				assert.deepStrictEqual(outcome.stalled, [a]);
				const { error, site } = failedOf(yield* engine.folder(a));
				assert.strictEqual(error._tag, "PlatformError");
				assert.include(error.message, "could not be read in time");
				assert.strictEqual(site.phase, "project-config");
				resolvedOf(yield* engine.folder(b));
				assert.deepStrictEqual((yield* send(engine, [added(folderAt(b))])).stalled, [], "control: the queue is free");
				yield* Deferred.succeed(stall.release, undefined);
			}).pipe(Effect.scoped),
		),
	);

	it.effect("keeps its last good state, and starts no second read while the first is under way", () =>
		twoProjects(({ a, file, stall }) =>
			Effect.gen(function* () {
				const engine = yield* build();
				yield* send(engine, [added(folderAt(a))]);
				const good = resolvedOf(yield* engine.folder(a));
				yield* writeTree(a, { "okfit.toml": EDITED });
				stall.armed = true;
				const first = yield* sendPastLimit(engine, stall, [changed(file)]);
				assert.deepStrictEqual([first.stalled, first.accepted, first.folders.size], [[a], [], 0]);
				assert.strictEqual(resolvedOf(yield* engine.folder(a)), good);
				// Whatever asks for the folder next is answered at once: the clock does not move here.
				assert.deepStrictEqual(first.overran, [a], "this event's read ran over");
				for (const next of [changed(file), added(folderAt(a))]) {
					const { stalled, overran } = yield* send(engine, [next]);
					assert.deepStrictEqual([stalled, overran], [[a], []], "that of an earlier event did");
				}
				assert.strictEqual(stall.begun, 1);
				yield* Deferred.succeed(stall.release, undefined);
			}).pipe(Effect.scoped),
		),
	);

	it.effect("a read that ends late writes nothing, and the next event reads the file again", () =>
		twoProjects(({ a, file, stall }) =>
			Effect.gen(function* () {
				const engine = yield* build();
				yield* send(engine, [added(folderAt(a))]);
				const good = resolvedOf(yield* engine.folder(a));
				stall.armed = true;
				yield* writeTree(a, { "okfit.toml": EDITED });
				assert.deepStrictEqual((yield* sendPastLimit(engine, stall, [added(folderAt(a))])).stalled, [a]);
				stall.armed = false;
				yield* Deferred.succeed(stall.release, undefined);
				while (stall.over < stall.begun) yield* Effect.promise(macrotask);
				yield* turns;
				assert.strictEqual(resolvedOf(yield* engine.folder(a)), good);
				assert.strictEqual((yield* sourceAt(engine, file))?.revision, 1);

				// The rest of the abandoned resolution may still be reading: until it is over the folder is not read again.
				let next = yield* send(engine, [changed(file)]);
				while (next.stalled.length > 0) {
					assert.deepStrictEqual(next.accepted, []);
					yield* Effect.promise(macrotask);
					next = yield* send(engine, [changed(file)]);
				}
				assert.deepStrictEqual(next.accepted, [file]);
				assert.strictEqual(resolvedOf(yield* engine.folder(a)).resolved.config.lint?.broken_links, "off");
			}).pipe(Effect.scoped),
		),
	);

	it.effect("a file the event says is gone still leaves the record", () =>
		twoProjects(({ a, stall }) =>
			Effect.gen(function* () {
				const engine = yield* build();
				yield* send(engine, [added(folderAt(a))]);
				const local = join(a, "okfit.local.toml");
				assert.isDefined(yield* sourceAt(engine, local), "control: the local file is on record");
				stall.armed = true;
				assert.deepStrictEqual((yield* sendPastLimit(engine, stall, [removed(local)])).stalled, [a]);
				assert.isUndefined(yield* sourceAt(engine, local));
				yield* Deferred.succeed(stall.release, undefined);
			}).pipe(Effect.scoped),
		),
	);

	it.effect(
		"can be interrupted while it waits, by a fiber that cannot be, and closing the engine waits for no read",
		() =>
			twoProjects(({ a, stall }) =>
				Effect.gen(function* () {
					const scope = yield* Scope.make();
					const engine = yield* Scope.provide(build(), scope);
					stall.armed = true;
					const sending = yield* Effect.forkChild(Effect.uninterruptible(send(engine, [added(folderAt(a))])));
					yield* Deferred.await(stall.arrived);
					// Neither waits for the read, which nothing has released, nor for the clock.
					yield* Fiber.interrupt(sending);
					yield* Scope.close(scope, Exit.void);
					assert.strictEqual(stall.over, 0, "control: the read is still under way");
					yield* Deferred.succeed(stall.release, undefined);
				}),
			),
	);

	it.effect("without a limit is waited for as long as it takes", () =>
		twoProjects(({ a, stall }) =>
			Effect.gen(function* () {
				const engine = yield* makeForFolders({ disabledChecks: NO_GIT_CHECKS });
				stall.armed = true;
				const sending = yield* Effect.forkChild(send(engine, [added(folderAt(a))]));
				yield* Deferred.await(stall.arrived);
				yield* TestClock.adjust("1 hour");
				yield* Effect.promise(macrotask);
				assert.isUndefined(sending.pollUnsafe());
				yield* Deferred.succeed(stall.release, undefined);
				assert.deepStrictEqual((yield* Fiber.join(sending)).stalled, []);
				resolvedOf(yield* engine.folder(a));
			}).pipe(Effect.scoped),
		),
	);

	it.effect("folders that share one stalled file are waited for once, together", () =>
		withDir("okfit-stalled-", (dir) => {
			const file = join(dir, "okfit.toml");
			const { stall, layer } = makeStall(file);
			const nested = ["one", "two", "three", "four", "five"].map((name) => join(dir, name));
			return Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				for (const folder of nested) yield* writeTree(folder, { "notes.txt": "x" });
				const engine = yield* build();
				const folders = [dir, ...nested];
				yield* send(
					engine,
					folders.map((folder) => added(folderAt(folder))),
				);
				for (const folder of folders) resolvedOf(yield* engine.folder(folder));
				stall.armed = true;
				const outcome = yield* sendPastLimit(engine, stall, [changed(file)]);
				assert.deepStrictEqual([...outcome.stalled].sort(), [...folders].sort());
				assert.deepStrictEqual([...outcome.overran].sort(), [...folders].sort());
				assert.strictEqual(stall.begun, 1);
				// Not one of them is waited for again: the clock does not move here.
				for (const folder of folders) {
					assert.deepStrictEqual((yield* send(engine, [added(folderAt(folder))])).stalled, [folder]);
				}
				assert.strictEqual(stall.begun, 1);
				yield* Deferred.succeed(stall.release, undefined);
			}).pipe(Effect.scoped, Effect.provide(layer));
		}),
	);

	it.effect("folders that share one stalled file and are asked for one by one cost one read", () =>
		withDir("okfit-stalled-", (dir) => {
			const { stall, layer } = makeStall(join(dir, "okfit.toml"));
			const folders = [dir, ...["one", "two", "three", "four"].map((name) => join(dir, name))];
			return Effect.gen(function* () {
				yield* writeTree(dir, PROJECT_TREE);
				for (const folder of folders) yield* writeTree(folder, { "notes.txt": "x" });
				const engine = yield* build();
				for (const folder of folders) yield* send(engine, [added(folderAt(folder))]);
				stall.armed = true;
				assert.deepStrictEqual((yield* sendPastLimit(engine, stall, [added(folderAt(dir))])).stalled, [dir]);
				// The clock does not move here.
				for (const folder of folders) {
					assert.deepStrictEqual((yield* send(engine, [added(folderAt(folder))])).stalled, [folder]);
				}
				assert.strictEqual(stall.begun, 1);
				yield* Deferred.succeed(stall.release, undefined);
			}).pipe(Effect.scoped, Effect.provide(layer));
		}),
	);

	it.effect("unrelated folders that all stall cost one limit, and leave the process threads to read with", () =>
		withDir("okfit-stalled-", (dir) => {
			const dead = ["a", "b", "c", "d", "e", "f"].map((name) => join(dir, name));
			const { stall, layer } = makeStall(...dead.map((folder) => join(folder, "okfit.toml")));
			return Effect.gen(function* () {
				for (const folder of dead) yield* writeTree(folder, PROJECT_TREE);
				const engine = yield* build();
				stall.armed = true;
				const outcome = yield* sendPastLimit(
					engine,
					stall,
					dead.map((folder) => added(folderAt(folder))),
				);
				assert.deepStrictEqual([...outcome.stalled].sort(), dead);
				for (const folder of dead)
					assert.strictEqual(failedOf(yield* engine.folder(folder)).error._tag, "PlatformError");
				// Each asked for by an event of its own, as the language server does: at most one limit each, and none at the cap.
				for (const folder of dead) {
					const sending = yield* Effect.forkChild(send(engine, [added(folderAt(folder))]), { startImmediately: true });
					yield* quiet(stall);
					if (sending.pollUnsafe() === undefined) yield* TestClock.adjust(LIMIT);
					assert.deepStrictEqual((yield* Fiber.join(sending)).stalled, [folder]);
				}
				assert.isBelow(stall.begun, POOL);
				assert.strictEqual(stall.over, 0, "control: every read is still under way");
				const last = yield* Effect.forkChild(send(engine, [added(folderAt(dead[5] ?? ""))]), {
					startImmediately: true,
				});
				yield* turns;
				assert.isDefined(last.pollUnsafe(), "at the cap an event waits for nothing");

				stall.armed = false;
				yield* Deferred.succeed(stall.release, undefined);
				let next = yield* send(
					engine,
					dead.map((folder) => added(folderAt(folder))),
				);
				while (next.stalled.length > 0) {
					yield* Effect.promise(macrotask);
					next = yield* send(
						engine,
						dead.map((folder) => added(folderAt(folder))),
					);
				}
				for (const folder of dead) resolvedOf(yield* engine.folder(folder));
			}).pipe(Effect.scoped, Effect.provide(layer));
		}),
	);

	it.effect("a changed file that stalls leaves time to read the folder of another that changed", () =>
		twoProjects(({ a, b, file, stall }) =>
			Effect.gen(function* () {
				const engine = yield* build();
				yield* send(engine, [added(folderAt(a)), added(folderAt(b))]);
				stall.armed = true;
				yield* writeTree(b, { "okfit.toml": EDITED });
				const sending = yield* Effect.forkChild(send(engine, [changed(file), changed(join(b, "okfit.toml"))]), {
					startImmediately: true,
				});
				yield* Deferred.await(stall.arrived);
				yield* quiet(stall);
				yield* TestClock.adjust("5 seconds");
				const outcome = yield* Fiber.join(sending);
				assert.deepStrictEqual(outcome.stalled, [a]);
				assert.strictEqual(resolvedOf(yield* engine.folder(b)).resolved.config.lint?.broken_links, "off");
				yield* Deferred.succeed(stall.release, undefined);
			}).pipe(Effect.scoped),
		),
	);

	it.effect("says once when a read that ran over has ended, and nothing of one in time or once closed", () =>
		twoProjects(({ a, b, stall }) =>
			Effect.gen(function* () {
				let ended = 0;
				const scope = yield* Scope.make();
				const engine = yield* Scope.provide(
					build(() => void ended++),
					scope,
				);
				yield* send(engine, [added(folderAt(b))]);
				stall.armed = true;
				yield* sendPastLimit(engine, stall, [added(folderAt(a))]);
				yield* turns;
				assert.strictEqual(ended, 0);
				stall.armed = false;
				yield* Deferred.succeed(stall.release, undefined);
				while (ended === 0) yield* Effect.promise(macrotask);
				yield* turns;
				assert.strictEqual(ended, 1);

				stall.armed = true;
				stall.arrived = Deferred.makeUnsafe<void>();
				stall.release = Deferred.makeUnsafe<void>();
				yield* sendPastLimit(engine, stall, [added(folderAt(a))]);
				yield* Scope.close(scope, Exit.void);
				yield* Deferred.succeed(stall.release, undefined);
				while (stall.over < stall.begun) yield* Effect.promise(macrotask);
				yield* turns;
				assert.strictEqual(ended, 1);
			}),
		),
	);

	it.effect("asks whether paths are there within one limit, and leaves out those that did not answer", () =>
		withDir("okfit-stalled-", (dir) => {
			const [here, gone, dead] = [join(dir, "here"), join(dir, "gone"), join(dir, "dead")];
			const release = Deferred.makeUnsafe<void>();
			const layer = Layer.provideMerge(
				Layer.effect(
					FileSystem.FileSystem,
					Effect.map(
						FileSystem.FileSystem,
						(fs): FileSystem.FileSystem => ({
							...fs,
							exists: (path) => (path === dead ? Effect.as(Deferred.await(release), true) : fs.exists(path)),
						}),
					),
				),
				foldersPlatform,
			);
			return Effect.gen(function* () {
				yield* writeTree(here, { "notes.txt": "x" });
				const engine = yield* build();
				const asking = yield* Effect.forkChild(engine.present([here, gone, dead]), { startImmediately: true });
				yield* turns;
				yield* TestClock.adjust(LIMIT);
				assert.deepStrictEqual(
					yield* Fiber.join(asking),
					new Map([
						[here, true],
						[gone, false],
					]),
				);
				assert.deepStrictEqual([...(yield* engine.present([dead, here]))], [[here, true]]);
				yield* Deferred.succeed(release, undefined);
			}).pipe(Effect.scoped, Effect.provide(layer));
		}),
	);
});
