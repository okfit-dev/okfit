import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import type { ExternalOutcome } from "../../src/profiles/external.js";
import { makeExternalCache } from "../../src/profiles/externalCache.js";

const refused = (message: string): ExternalOutcome => ({
	_tag: "Refused",
	refusal: { code: "profile-unloadable", message },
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

describe("the external profile cache", () => {
	it.effect("a hit never runs the load again and answers the one value", () =>
		Effect.gen(function* () {
			const cache = yield* makeExternalCache(8);
			const load = counting("a");
			const first = yield* cache.get("/p/okfit-profile.toml", "r1", true, load.effect);
			const second = yield* cache.get("/p/okfit-profile.toml", "r1", true, load.effect);
			assert.strictEqual(first, second);
			assert.strictEqual(load.runs(), 1);
		}),
	);

	it.effect("whether the code may run is part of the key", () =>
		Effect.gen(function* () {
			const cache = yield* makeExternalCache(8);
			const ran = counting("ran");
			const held = counting("held");
			const a = yield* cache.get("/p/m", "r1", true, ran.effect);
			const b = yield* cache.get("/p/m", "r1", false, held.effect);
			assert.notStrictEqual(a, b);
			assert.strictEqual(ran.runs(), 1);
			assert.strictEqual(held.runs(), 1);
		}),
	);

	it.effect("one manifest path keeps only its current revision: an older one is evicted", () =>
		Effect.gen(function* () {
			const cache = yield* makeExternalCache(8);
			const one = counting("one");
			const two = counting("two");
			yield* cache.get("/p/m", "r1", true, one.effect);
			yield* cache.get("/p/m", "r1", false, one.effect);
			assert.deepStrictEqual(cache.held(), [{ manifest: "/p/m", revision: "r1", variants: 2 }]);
			yield* cache.get("/p/m", "r2", true, two.effect);
			assert.deepStrictEqual(cache.held(), [{ manifest: "/p/m", revision: "r2", variants: 1 }]);
			// the first revision is gone: asking for it loads it again
			yield* cache.get("/p/m", "r1", true, one.effect);
			assert.strictEqual(one.runs(), 3);
			assert.deepStrictEqual(cache.held(), [{ manifest: "/p/m", revision: "r1", variants: 1 }]);
		}),
	);

	it.effect("only `capacity` manifest paths are kept, the least recently asked leaving first", () =>
		Effect.gen(function* () {
			const cache = yield* makeExternalCache(2);
			const load = counting("x");
			yield* cache.get("/a", "r", true, load.effect);
			yield* cache.get("/b", "r", true, load.effect);
			yield* cache.get("/a", "r", true, load.effect);
			yield* cache.get("/c", "r", true, load.effect);
			assert.deepStrictEqual(
				cache.held().map((entry) => entry.manifest),
				["/a", "/c"],
			);
		}),
	);

	it.effect("two requests for one profile at once run one load", () =>
		Effect.gen(function* () {
			const cache = yield* makeExternalCache(8);
			const gate = yield* Deferred.make<void>();
			let runs = 0;
			const slow = Effect.gen(function* () {
				runs += 1;
				yield* Deferred.await(gate);
				return refused("slow");
			});
			const both = yield* Effect.forkChild(
				Effect.all([cache.get("/p", "r", true, slow), cache.get("/p", "r", true, slow)], { concurrency: 2 }),
			);
			yield* Effect.yieldNow;
			yield* Deferred.succeed(gate, undefined);
			const [a, b] = yield* Fiber.join(both);
			assert.strictEqual(a, b);
			assert.strictEqual(runs, 1);
		}),
	);
});
