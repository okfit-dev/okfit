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

/**
 * A file whose reads do not answer while `armed`. No interrupt reaches one either, as none reaches a call the operating
 * system is in: only `release` ends it. `begun` counts them and `over` those that ended.
 */
const makeStall = (path: string) => {
	const stall = {
		armed: false,
		begun: 0,
		over: 0,
		arrived: Deferred.makeUnsafe<void>(),
		release: Deferred.makeUnsafe<void>(),
	};
	const layer = Layer.provideMerge(
		Layer.effect(
			FileSystem.FileSystem,
			Effect.map(
				FileSystem.FileSystem,
				(fs): FileSystem.FileSystem => ({
					...fs,
					readFileString: (file, encoding) =>
						Effect.suspend(() => {
							const read = fs.readFileString(file, encoding);
							if (!stall.armed || file !== path) return read;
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

const build = () => makeForFolders({ disabledChecks: NO_GIT_CHECKS, configReadLimit: LIMIT });

/** Lets every callback and fiber that is ready run, many times over; waits on no clock. */
const turns = Effect.gen(function* () {
	for (let turn = 0; turn < 20; turn++) yield* Effect.promise(macrotask);
});

type Stall = ReturnType<typeof makeStall>["stall"];

/** Sends `changes`, and once a read has stalled lets the clock pass the limit, one time. */
const sendPastLimit = (engine: FoldersEngine, stall: Stall, changes: Parameters<typeof send>[1]) =>
	Effect.gen(function* () {
		const sending = yield* Effect.forkChild(send(engine, changes), { startImmediately: true });
		yield* Deferred.await(stall.arrived);
		yield* turns;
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
				assert.deepStrictEqual((yield* send(engine, [changed(file)])).stalled, [a]);
				assert.deepStrictEqual((yield* send(engine, [added(folderAt(a))])).stalled, [a]);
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
});
