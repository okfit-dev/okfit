import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { makeLoadCache } from "../../src/plugins/loadCache.js";
import type { PluginOutcome } from "../../src/plugins/resolver.js";

const refused = (message: string): PluginOutcome => ({
	_tag: "Refused",
	refusal: { code: "plugin-unloadable", reason: message, message },
});

/** A load that counts how often it ran and answers `message`. */
const counting = (message: string) => {
	let runs = 0;
	return {
		effect: Effect.sync(() => {
			runs += 1;
			return refused(message);
		}),
		runs: () => runs,
	};
};

describe("the cache of loads", { timeout: 60_000 }, () => {
	it.effect("a hit never runs the load again and answers the one value", () =>
		Effect.gen(function* () {
			const cache = yield* makeLoadCache<PluginOutcome>(8);
			const load = counting("a");
			const first = yield* cache.get("/p/plugin.js", "r1", "run", load.effect);
			const second = yield* cache.get("/p/plugin.js", "r1", "run", load.effect);
			assert.strictEqual(first, second);
			assert.strictEqual(load.runs(), 1);
		}),
	);

	it.effect("the variant is part of the key: run, disallowed and untrusted are three outcomes", () =>
		Effect.gen(function* () {
			const cache = yield* makeLoadCache<PluginOutcome>(8);
			const ran = counting("ran");
			const off = counting("disallowed");
			const held = counting("held");
			const a = yield* cache.get("/p/m", "r1", "run", ran.effect);
			const b = yield* cache.get("/p/m", "r1", "untrusted", held.effect);
			const c = yield* cache.get("/p/m", "r1", "disallowed", off.effect);
			assert.notStrictEqual(a, b);
			assert.notStrictEqual(b, c);
			assert.notStrictEqual(a, c);
			assert.deepStrictEqual([ran.runs(), held.runs(), off.runs()], [1, 1, 1]);
			assert.deepStrictEqual(cache.held(), [{ file: "/p/m", revision: "r1", variants: 3 }]);
		}),
	);

	it.effect("one path keeps only its current revision: an older one is evicted", () =>
		Effect.gen(function* () {
			const cache = yield* makeLoadCache<PluginOutcome>(8);
			const one = counting("one");
			const two = counting("two");
			yield* cache.get("/p/m", "r1", "run", one.effect);
			yield* cache.get("/p/m", "r1", "untrusted", one.effect);
			assert.deepStrictEqual(cache.held(), [{ file: "/p/m", revision: "r1", variants: 2 }]);
			yield* cache.get("/p/m", "r2", "run", two.effect);
			assert.deepStrictEqual(cache.held(), [{ file: "/p/m", revision: "r2", variants: 1 }]);
			// the first revision is gone: asking for it loads it again
			yield* cache.get("/p/m", "r1", "run", one.effect);
			assert.strictEqual(one.runs(), 3);
			assert.deepStrictEqual(cache.held(), [{ file: "/p/m", revision: "r1", variants: 1 }]);
		}),
	);

	it.effect("only `capacity` paths are kept, the least recently asked leaving first", () =>
		Effect.gen(function* () {
			const cache = yield* makeLoadCache<PluginOutcome>(2);
			const load = counting("x");
			yield* cache.get("/a", "r", "run", load.effect);
			yield* cache.get("/b", "r", "run", load.effect);
			yield* cache.get("/a", "r", "run", load.effect);
			yield* cache.get("/c", "r", "run", load.effect);
			assert.deepStrictEqual(
				cache.held().map((entry) => entry.file),
				["/a", "/c"],
			);
		}),
	);

	it.effect("two requests for one profile at once run one load", () =>
		Effect.gen(function* () {
			const cache = yield* makeLoadCache<PluginOutcome>(8);
			const gate = yield* Deferred.make<void>();
			let runs = 0;
			const slow = Effect.gen(function* () {
				runs += 1;
				yield* Deferred.await(gate);
				return refused("slow");
			});
			const both = yield* Effect.forkChild(
				Effect.all([cache.get("/p", "r", "run", slow), cache.get("/p", "r", "run", slow)], { concurrency: 2 }),
			);
			yield* Effect.yieldNow;
			yield* Deferred.succeed(gate, undefined);
			const [a, b] = yield* Fiber.join(both);
			assert.strictEqual(a, b);
			assert.strictEqual(runs, 1);
		}),
	);

	it.effect("an outcome it is told not to keep answers whoever waits for it, and the next request loads again", () =>
		Effect.gen(function* () {
			const cache = yield* makeLoadCache<PluginOutcome>(8, () => false);
			const gate = yield* Deferred.make<void>();
			const load = counting("again");
			const held = Effect.andThen(Deferred.await(gate), load.effect);
			const waiting = yield* Effect.forkChild(
				Effect.all([cache.get("/p/m", "r1", "run", held), cache.get("/p/m", "r1", "run", held)], { concurrency: 2 }),
			);
			yield* Effect.yieldNow;
			yield* Deferred.succeed(gate, undefined);
			const [a, b] = yield* Fiber.join(waiting);
			assert.strictEqual(a, b);
			assert.strictEqual(load.runs(), 1);
			yield* cache.get("/p/m", "r1", "run", held);
			assert.strictEqual(load.runs(), 2);
		}),
	);
});
