import { assert, describe, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { makeCoalescer } from "../../src/session/coalesce.js";

const recorded = Effect.gen(function* () {
	const deliveries = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([]);
	const coalescer = yield* makeCoalescer({ quiet: "200 millis", maxWait: "1 second" }, (paths) =>
		Ref.update(deliveries, (all) => [...all, paths]),
	);
	return { deliveries, coalescer };
});

describe("makeCoalescer", () => {
	it.effect("a burst of offers inside the quiet period is delivered once, as its distinct paths, after the burst", () =>
		Effect.gen(function* () {
			const { deliveries, coalescer } = yield* recorded;
			yield* coalescer.offer(["/p/checks.js"]);
			yield* TestClock.adjust("150 millis");
			yield* coalescer.offer(["/p/checks.js", "/p/okfit-profile.toml"]);
			yield* TestClock.adjust("150 millis");
			yield* coalescer.offer(["/p/checks.js"]);
			// 300 ms passed, but no 200 ms of quiet: nothing was delivered
			assert.deepStrictEqual(yield* Ref.get(deliveries), []);
			yield* TestClock.adjust("200 millis");
			assert.deepStrictEqual(yield* Ref.get(deliveries), [["/p/checks.js", "/p/okfit-profile.toml"]]);
		}).pipe(Effect.scoped),
	);

	it.effect("an offer after a delivery starts the next burst", () =>
		Effect.gen(function* () {
			const { deliveries, coalescer } = yield* recorded;
			yield* coalescer.offer(["/a"]);
			yield* TestClock.adjust("200 millis");
			yield* coalescer.offer(["/b"]);
			yield* TestClock.adjust("200 millis");
			assert.deepStrictEqual(yield* Ref.get(deliveries), [["/a"], ["/b"]]);
		}).pipe(Effect.scoped),
	);

	it.effect("discard drops what is pending, and the quiet period then delivers nothing", () =>
		Effect.gen(function* () {
			const { deliveries, coalescer } = yield* recorded;
			yield* coalescer.discard;
			assert.deepStrictEqual(yield* Ref.get(deliveries), []);
			yield* coalescer.offer(["/a"]);
			yield* coalescer.discard;
			yield* TestClock.adjust("400 millis");
			assert.deepStrictEqual(yield* Ref.get(deliveries), []);
			// control: an offer after the discard is delivered as the start of the next burst
			yield* coalescer.offer(["/b"]);
			yield* TestClock.adjust("400 millis");
			assert.deepStrictEqual(yield* Ref.get(deliveries), [["/b"]]);
		}).pipe(Effect.scoped),
	);

	it.effect("a discard ends the quiet period that was running, so a later burst is not delivered early", () =>
		Effect.gen(function* () {
			const { deliveries, coalescer } = yield* recorded;
			yield* coalescer.offer(["/a"]);
			yield* TestClock.adjust("150 millis");
			yield* coalescer.discard;
			yield* coalescer.offer(["/b"]);
			// 100 ms after the second offer, 250 after the first: the first's quiet period would have ended
			yield* TestClock.adjust("100 millis");
			assert.deepStrictEqual(yield* Ref.get(deliveries), []);
			yield* TestClock.adjust("100 millis");
			assert.deepStrictEqual(yield* Ref.get(deliveries), [["/b"]]);
		}).pipe(Effect.scoped),
	);

	it.effect("a burst that never goes quiet is delivered once the longest wait is over, and the rest later", () =>
		Effect.gen(function* () {
			const { deliveries, coalescer } = yield* recorded;
			// an offer every 150 ms: no 200 ms of quiet ever passes
			for (let turn = 0; turn < 7; turn++) {
				yield* coalescer.offer([`/p/${turn}`]);
				if (turn < 6) yield* TestClock.adjust("150 millis");
			}
			assert.deepStrictEqual(yield* Ref.get(deliveries), []);
			yield* TestClock.adjust("100 millis");
			assert.deepStrictEqual(yield* Ref.get(deliveries), [[0, 1, 2, 3, 4, 5, 6].map((turn) => `/p/${turn}`)]);
			// the next burst has a wait of its own, counted from its first offer
			yield* coalescer.offer(["/q"]);
			yield* TestClock.adjust("150 millis");
			yield* coalescer.offer(["/r"]);
			yield* TestClock.adjust("150 millis");
			assert.lengthOf(yield* Ref.get(deliveries), 1);
			yield* TestClock.adjust("50 millis");
			assert.deepStrictEqual((yield* Ref.get(deliveries))[1], ["/q", "/r"]);
		}).pipe(Effect.scoped),
	);
});
