import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
});
