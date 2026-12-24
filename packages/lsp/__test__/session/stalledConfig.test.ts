import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { CONFIG_READ_LIMIT } from "../../src/session/window.js";
import { copyFixtureProject } from "../utils/fixture.js";
import type { ArmedRead } from "../utils/windowEngine.js";
import { armedRead, platformWithArmedRead } from "../utils/windowEngine.js";

/** Two projects, `a` and `b`, over a platform that holds the reads of `a`'s config once `held` is armed. */
const setup = Effect.gen(function* () {
	const { root: a } = yield* copyFixtureProject({ okfVersion: "0.3" });
	const { root: b } = yield* copyFixtureProject({ okfVersion: "0.3" });
	const config = join(a, ".okfit.toml");
	const good = yield* Effect.promise(() => readFile(config, "utf8"));
	const write = (text: string) => Effect.promise(() => writeFile(config, text, "utf8"));
	return { a, b, config, good, write, held: armedRead(config) };
});

const registryOver = Effect.gen(function* () {
	const told: Array<readonly [string, boolean]> = [];
	const registry = yield* makeSessionRegistry({
		delay: "10 millis",
		maxWait: "10 seconds",
		onRevalidate: () => Effect.void,
		onDispose: () => Effect.void,
		onStalled: (folder, kept) => Effect.sync(() => void told.push([folder, kept])),
	});
	return { told, registry };
});

/** Runs `work`, and once it waits for a held read lets the clock pass the limit. */
const pastLimit = <A, E, R>(held: ArmedRead, work: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const running = yield* Effect.forkChild(work, { startImmediately: true });
		yield* Deferred.await(held.arrived);
		yield* Effect.yieldNow;
		yield* TestClock.adjust(CONFIG_READ_LIMIT);
		return yield* Fiber.join(running);
	});

const doc = (root: string) => join(root, "okf", "modules", "alpha.md");

describe("a folder whose config read does not answer (#623)", () => {
	it.effect("keeps its last good config, is said once, and is read again by the next event", () =>
		Effect.gen(function* () {
			const { a, b, config, good, write, held } = yield* setup;
			yield* Effect.gen(function* () {
				const { told, registry } = yield* registryOver;
				yield* registry.setFolders([a, b]);
				const handle = Option.getOrThrow(yield* registry.sessionFor(doc(a)));
				const served = Effect.map(
					registry.sessions,
					(live) => live.find(({ bundleRoot }) => bundleRoot === handle.bundleRoot)?.entry.config.lint?.broken_links,
				);
				const before = yield* served;

				yield* write(`${good}\nbroken_links = "off"\n`);
				held.armed = true;
				yield* pastLimit(held, registry.configChanged([config]));
				assert.deepStrictEqual(told, [[a, true]]);
				assert.strictEqual(yield* served, before);
				assert.deepStrictEqual(yield* registry.failed, []);

				// The read is still under way: nothing waits for it again, another folder is served, and nobody is told twice.
				assert.isTrue(Option.isNone(yield* registry.refreshRoot(handle)));
				assert.isTrue(Option.isSome(yield* registry.sessionFor(doc(b))));
				yield* registry.refreshFolder(a);
				assert.deepStrictEqual(told, [[a, true]]);
				assert.strictEqual(held.begun, 1);

				held.armed = false;
				yield* Deferred.succeed(held.release, undefined);
				while ((yield* served) !== "off") {
					yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
					yield* registry.configChanged([config]);
				}
				assert.deepStrictEqual(told, [[a, true]]);
			}).pipe(Effect.provide(platformWithArmedRead(held)));
		}).pipe(Effect.scoped),
	);

	it.effect("fails when it was never resolved, and is served once it can be read", () =>
		Effect.gen(function* () {
			const { a, b, held } = yield* setup;
			yield* Effect.gen(function* () {
				const { told, registry } = yield* registryOver;
				held.armed = true;
				yield* registry.setFolders([a, b]);
				assert.isTrue(Option.isNone(yield* pastLimit(held, registry.sessionFor(doc(a)))));
				assert.deepStrictEqual(told, [[a, false]]);
				assert.deepStrictEqual(yield* registry.failed, [a]);
				assert.isTrue(Option.isSome(yield* registry.sessionFor(doc(b))));

				held.armed = false;
				yield* Deferred.succeed(held.release, undefined);
				while (Option.isNone(yield* registry.sessionFor(doc(a)))) {
					yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
				}
				assert.deepStrictEqual(yield* registry.failed, []);
				assert.deepStrictEqual(told, [[a, false]]);
			}).pipe(Effect.provide(platformWithArmedRead(held)));
		}).pipe(Effect.scoped),
	);

	it.effect("shared by nested folders is waited for once when a document of the innermost is opened", () =>
		Effect.gen(function* () {
			const { a, held } = yield* setup;
			const inner = join(a, "okf");
			const deepest = join(inner, "modules");
			yield* Effect.gen(function* () {
				const { told, registry } = yield* registryOver;
				held.armed = true;
				yield* registry.setFolders([a, inner, deepest]);
				// One limit, whatever the number of folders over the document.
				assert.isTrue(Option.isNone(yield* pastLimit(held, registry.sessionFor(doc(a)))));
				assert.deepStrictEqual(told.map(([folder]) => folder).sort(), [a, inner, deepest].sort());
				yield* Deferred.succeed(held.release, undefined);
			}).pipe(Effect.provide(platformWithArmedRead(held)));
		}).pipe(Effect.scoped),
	);

	it.effect("does not keep a bundle that another folder serves too from being validated", () =>
		Effect.gen(function* () {
			const { a, b, good, config, write, held } = yield* setup;
			const shared = join(a, "..", `${basename(a)}-shared`);
			yield* Effect.acquireRelease(
				Effect.promise(async () => {
					await cp(join(a, "okf"), join(shared, "kb"), { recursive: true });
					await writeFile(join(shared, "kb", "okfit.toml"), '[bundle]\npath = "."\nprofile = "none"\n', "utf8");
				}),
				() => Effect.promise(() => rm(shared, { recursive: true, force: true })),
			);
			const mounting = `[bundle]\npath = "okf"\n\n${good}\n[checkouts.shared]\nrepo = "o/shared"\npath = "../${basename(shared)}"\nkind = "path"\nbundles = ["kb"]\n`;
			yield* write(mounting);
			yield* Effect.promise(() => writeFile(join(b, ".okfit.toml"), mounting, "utf8"));
			yield* Effect.gen(function* () {
				const { registry } = yield* registryOver;
				yield* registry.setFolders([a, b]);
				yield* registry.warm(a);
				yield* registry.warm(b);
				const handle = (yield* registry.sessions).find(({ bundleRoot }) => bundleRoot === join(shared, "kb"));
				if (handle === undefined) return assert.fail("control: the shared bundle is served");
				assert.strictEqual(handle.folder, a, "control: the folder that stalls decides it");
				held.armed = true;
				yield* pastLimit(held, registry.configChanged([config]));
				assert.isTrue(Option.isSome(yield* registry.refreshRoot(handle)));
				const alone = (yield* registry.sessions).find(({ bundleRoot }) => bundleRoot === join(a, "okf"));
				if (alone === undefined) return assert.fail("control: the first folder's own bundle is served");
				assert.isTrue(Option.isNone(yield* registry.refreshRoot(alone)), "control: no other folder serves this one");
				yield* Deferred.succeed(held.release, undefined);
			}).pipe(Effect.provide(platformWithArmedRead(held)));
		}).pipe(Effect.scoped),
	);
});
