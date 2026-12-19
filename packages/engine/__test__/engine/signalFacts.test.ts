import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Graph, Layer, Option } from "effect";
import { Digest } from "effect/crypto";
import type { EngineShape } from "../../src/engine/Engine.js";
import { make as makePinned } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import type { SnapshotNode } from "../../src/facts/snapshot.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, inputsAt, pinned } from "../utils/engine.js";
import { macrotask, snapshotLabel, snapshotNodes } from "../utils/factGraph.js";
import { softwareProject } from "../utils/profiles.js";

// A concept's trust signal is a fact keyed on the concept (`signal[root\0file]`): an `edit` event recomputes the signal
// of the edited concept only, and the digest a bound verification needs is hashed outside the graph (`Digest` is an
// effect) and committed as a source (`signalInput[root\0file]`) for the concepts whose bytes changed.

const OTHER = "/repo/other";
const A = `${ROOT}/a.md`;
const V = `${ROOT}/v.md`;
const W = `${ROOT}/w.md`;
const keyOf = (root: string, file: string) => `${root}\0${file}`;

/** A human verification bound to a content digest that does not match: needs a hash, and reads `drifted`. */
const bound = (title: string, body = "Body.") =>
	`---\ntype: Module\ntitle: ${title}\nverified:\n  - by: human:spencer\n    at: 2026-03-01T00:00:00Z\nx-okfit-integrity:\n  verified:\n    by: human:spencer\n    at: 2026-03-01T00:00:00Z\n    content: 0123456789abcdef\n---\n\n# ${title}\n\n${body}\n`;

const SEED = {
	[A]: moduleConcept("A"),
	[`${ROOT}/b.md`]: moduleConcept("B"),
	[V]: bound("V"),
	[W]: bound("W"),
	[`${OTHER}/a.md`]: moduleConcept("A"),
	[`${OTHER}/v.md`]: bound("V"),
};

/** The engine's platform with a `Digest` that counts every digest it computes. */
const counted = () => {
	const state = { digests: 0 };
	const counting = Layer.effect(
		Digest.Digest,
		Effect.map(Digest.Digest, (real) =>
			Digest.Digest.of({
				digest: (algorithm, data) => {
					state.digests += 1;
					return real.digest(algorithm, data);
				},
				digestHex: (algorithm, data) => {
					state.digests += 1;
					return real.digestHex(algorithm, data);
				},
			}),
		),
	).pipe(Layer.provide(NodeCrypto.layerDigest));
	// The counting `Digest` is merged last, so it is the one the engine reads.
	const layer = Layer.merge(enginePlatform(SEED), counting);
	return { state, layer };
};

const started = (roots: ReadonlyArray<string> = [ROOT]) =>
	Effect.gen(function* () {
		const software = yield* softwareProject;
		const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(
			engine,
			roots.map((root) => pinned(inputsAt(root, { config: sessionConfig(), profile: Option.some(software) }))),
		);
		const first = yield* engine.dispatch(eventOf([], { validate: [...roots], tier: "full" }));
		return { engine, first };
	});

const edit = (engine: EngineShape, path: string, text: string, roots: ReadonlyArray<string> = [ROOT]) =>
	engine.dispatch(eventOf([{ _tag: "DocumentOpened", path, text }], { validate: [...roots], tier: "edit" }));

/** The family keys of the signal facts an event recomputed, sorted. */
const signalsRecomputed = (outcome: EventOutcome): ReadonlyArray<string | undefined> =>
	outcome.recomputed
		.filter((fact) => fact.name === "signal")
		.map((fact) => fact.key)
		.sort();

const nodeOf = (engine: EngineShape, name: string, key: string) =>
	Effect.map(engine.snapshot(), (graph): SnapshotNode | undefined =>
		Array.from(Graph.values(Graph.nodes(graph))).find((node) => node.name === name && node.key === key),
	);

describe("a concept's trust signal is a fact of its own", () => {
	it.effect("a full event holds one signal per concept, and the report carries them", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			for (const file of ["a.md", "b.md", "v.md", "w.md"]) {
				assert.isDefined(yield* nodeOf(engine, "signal", keyOf(ROOT, file)), file);
			}
			// Only a concept with a bound verification has a digest to keep.
			const result = Option.getOrThrow(yield* engine.result(ROOT));
			assert.strictEqual(result.signals.get("v")?.integrity, "drifted");
			assert.strictEqual(result.signals.get("v")?.drift?.reason, "content-changed");
			assert.strictEqual(result.signals.get("a")?.integrity, "none");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit recomputes the signal of the edited concept only, and hashes nothing for the others", () => {
		const { state, layer } = counted();
		return Effect.gen(function* () {
			const { engine } = yield* started();
			const afterFull = state.digests;
			assert.isAbove(afterFull, 0, "the full event hashes the two bound concepts");
			const typed = yield* edit(engine, A, moduleConcept("A", "More prose."));
			assert.deepStrictEqual(signalsRecomputed(typed), [keyOf(ROOT, "a.md")]);
			assert.strictEqual(state.digests, afterFull, "an unbound concept's edit hashes nothing");
			// A bound concept: its bytes changed, so it is hashed again, and no other concept's signal recomputes.
			const bytes = yield* edit(engine, V, bound("V", "Changed body."));
			assert.deepStrictEqual(signalsRecomputed(bytes), [keyOf(ROOT, "v.md")]);
			assert.isAbove(state.digests, afterFull);
			// The full event hashed the two bound concepts; the edit hashed one of them, and only once.
			assert.strictEqual(state.digests - afterFull, afterFull / 2, "one concept hashed once");
			const result = Option.getOrThrow(yield* engine.result(ROOT));
			assert.strictEqual(result.signals.get("v")?.drift?.reason, "content-changed");
		}).pipe(Effect.provide(layer));
	});

	it.effect("an edit that leaves the signal as it was cuts off: the member recomputes, its revision stays", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const key = keyOf(ROOT, "a.md");
			const before = (yield* nodeOf(engine, "signal", key))?.revision;
			assert.isDefined(before);
			const typed = yield* edit(engine, A, moduleConcept("A", "More prose."));
			assert.deepStrictEqual(signalsRecomputed(typed), [key]);
			assert.strictEqual((yield* nodeOf(engine, "signal", key))?.revision, before);
			// Control: a verification the edit adds does move it.
			yield* edit(engine, A, bound("A"));
			assert.notStrictEqual((yield* nodeOf(engine, "signal", key))?.revision, before);
			assert.strictEqual(Option.getOrThrow(yield* engine.result(ROOT)).signals.get("a")?.integrity, "drifted");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an unchanged event recomputes no signal and hashes nothing", () => {
		const { state, layer } = counted();
		return Effect.gen(function* () {
			const { engine } = yield* started();
			const afterFull = state.digests;
			const again = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			assert.deepStrictEqual(signalsRecomputed(again), []);
			assert.strictEqual(state.digests, afterFull);
		}).pipe(Effect.provide(layer));
	});

	it.effect("removing a document releases its members", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const mine = (labels: ReadonlyArray<string>) => labels.filter((label) => label.includes("w.md"));
			const labelsOf = Effect.map(engine.snapshot(), (graph) => snapshotNodes(graph).map(snapshotLabel));
			// Positive control: the bound concept has both a signal and a digest in the graph.
			const before = mine(yield* labelsOf);
			assert.includeMembers(before, [`signal[${keyOf(ROOT, "w.md")}]`, `signalInput[${keyOf(ROOT, "w.md")}]`]);
			const fs = yield* FileSystem.FileSystem;
			yield* fs.remove(W);
			const after = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			yield* Effect.promise(macrotask);
			assert.deepStrictEqual(
				mine(yield* labelsOf).filter((label) => /^(signal|signalInput)\[/.test(label)),
				[],
			);
			assert.isDefined(yield* nodeOf(engine, "signal", keyOf(ROOT, "v.md")));
			assert.deepStrictEqual(signalsRecomputed(after), []);
			assert.deepStrictEqual([...Option.getOrThrow(yield* engine.result(ROOT)).signals.keys()].sort(), ["a", "b", "v"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a set of two bundles keeps their members apart", () =>
		Effect.gen(function* () {
			const { engine } = yield* started([ROOT, OTHER]);
			assert.isDefined(yield* nodeOf(engine, "signal", keyOf(ROOT, "a.md")));
			assert.isDefined(yield* nodeOf(engine, "signal", keyOf(OTHER, "a.md")));
			const typed = yield* edit(engine, A, moduleConcept("A", "More prose."), [ROOT, OTHER]);
			assert.deepStrictEqual(signalsRecomputed(typed), [keyOf(ROOT, "a.md")]);
			const other = Option.getOrThrow(yield* engine.result(OTHER));
			assert.deepStrictEqual([...other.signals.keys()].sort(), ["a", "v"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
