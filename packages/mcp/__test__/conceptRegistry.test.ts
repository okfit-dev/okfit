import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { McpStdio } from "@effected/mcp-kit";
import { McpHarness } from "@effected/mcp-kit/testing";
import { Bundle, LoadedBundle } from "@okfit/core";
import { Deferred, Effect, Layer } from "effect";
import { ConceptRegistry, conceptRegistryLayer } from "../src/internal/conceptRegistry.js";
import { copyFixtureProject } from "./utils/fixtureProject.js";
import { PlatformLayer } from "./utils/harness.js";

/** A server whose only resources are the concept registry's, and the registry itself for reconciles made outside a request. */
const serve = (root: string) =>
	Effect.gen(function* () {
		const made = yield* Deferred.make<ConceptRegistry["Service"]>();
		const Registry = conceptRegistryLayer(root).pipe(Layer.provide(Git.layer));
		const Grab = Layer.effectDiscard(
			Effect.gen(function* () {
				yield* Deferred.succeed(made, yield* ConceptRegistry);
			}),
		).pipe(Layer.provide(Registry));
		const harness = yield* McpHarness.make(
			McpStdio.layer({ name: "registry", version: "0.0.0", registrations: Grab }).pipe(Layer.provide(PlatformLayer)),
		).pipe(Effect.orDie);
		yield* harness.initialize;
		const listed = Effect.map(harness.listResources, (all) => all.map((resource) => resource.uri).sort());
		return { harness, registry: yield* Deferred.await(made), listed };
	});

describe("conceptRegistryLayer", () => {
	it.effect("lists exactly the concepts of the bundle it was last given, each once", () =>
		Effect.gen(function* () {
			const root = yield* copyFixtureProject("project");
			const full = yield* Bundle.load({ root: `${root}/bundle` });
			const kept = [...full.concepts].slice(0, 3);
			const subset = LoadedBundle.make({ ...full, concepts: new Map(kept) });
			assert.isAbove(full.concepts.size, kept.length, "control: the subset is a real subset");
			const everyUri = [...full.concepts.keys()].map((id) => `okf://concept/${id}`).sort();
			const subsetUris = kept.map(([id]) => `okf://concept/${id}`).sort();
			const { harness, registry, listed } = yield* serve(root);

			// Two reconciles of the same bundle together: one registration per concept, never two.
			yield* Effect.all([registry.reconcile(full), registry.reconcile(full)], { concurrency: "unbounded" });
			assert.deepStrictEqual(yield* listed, everyUri);
			// The harness counts cumulatively since it was made: each assertion below is a running total.
			const announced = harness.receivedCount("notifications/resources/list_changed");
			const afterFirst = yield* announced;
			assert.isAbove(afterFirst, 0, "control: the registrations announced, so the counter sees a real notification");

			// A bundle that lost concepts drops them from the list; the kept ones stay.
			yield* registry.reconcile(subset);
			assert.deepStrictEqual(yield* listed, subsetUris);
			assert.strictEqual(yield* announced, afterFirst + 1, "a list that shrank is one announcement");

			// The same bundle again changes nothing, and announces nothing.
			yield* registry.reconcile(subset);
			assert.deepStrictEqual(yield* listed, subsetUris);
			assert.strictEqual(yield* announced, afterFirst + 1, "the same bundle again announces nothing more");

			// The concepts come back.
			yield* registry.reconcile(full);
			assert.deepStrictEqual(yield* listed, everyUri);
			assert.strictEqual(yield* announced, afterFirst + 2, "the concepts coming back is one more announcement");
		}).pipe(Effect.scoped, Effect.provide(PlatformLayer), Effect.orDie),
	);
});
