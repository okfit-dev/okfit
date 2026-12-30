import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import type { SnapshotNode } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { MemoryFileSystemSeed } from "@effected/memfs";
import type { ActorPattern } from "@okfit/core";
import { Bundle, LoadedConcept } from "@okfit/core";
import { Effect, FileSystem, Graph, Layer, Option } from "effect";
import { Digest } from "effect/crypto";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ownParse } from "../../src/engine/reportFacts.js";
import type { LoadedProfile } from "../../src/plugins/compose.js";
import { Trust } from "../../src/provenance/Trust.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	bundleDropped,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
} from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";
import { softwareProject } from "../utils/profiles.js";
import { boundText, boundTo } from "../utils/signals.js";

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
const counted = (seed: MemoryFileSystemSeed = SEED) => {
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
	const layer = Layer.merge(enginePlatform(seed), counting);
	return { state, layer };
};

/** The `verified-drift` check hashes a bound concept for its own lint: off, so a digest counted here is a signal's. */
const NO_DRIFT_LINT: ReadonlySet<string> = new Set([...NO_GIT_CHECKS, "verified-drift"]);

const started = (roots: ReadonlyArray<string> = [ROOT]) =>
	Effect.gen(function* () {
		const software = yield* softwareProject;
		const engine = yield* makeGivenEngine({ disabledChecks: NO_DRIFT_LINT });
		yield* committing(
			engine,
			roots.map((root) => givenBundle(inputsAt(root, { config: sessionConfig(), profile: Option.some(software) }))),
		);
		const first = yield* engine.dispatch(eventOf([], { validate: [...roots], tier: "full" }));
		return { engine, first, software };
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
			const beforeBytes = state.digests;
			const bytes = yield* edit(engine, V, bound("V", "Changed body."));
			const bytesHashed = state.digests - beforeBytes;
			assert.deepStrictEqual(signalsRecomputed(bytes), [keyOf(ROOT, "v.md")]);
			assert.isAbove(state.digests, afterFull);
			// The edit hashed the one bound concept it changed, and only once: what one concept costs is measured, not assumed.
			const before = state.digests;
			const concept = Bundle.parseFile("v.md", bound("V")).concept;
			if (concept === undefined) return assert.fail("the fixture is not a concept");
			yield* Trust.contentDigest(concept);
			const perConcept = state.digests - before;
			assert.isAbove(perConcept, 0);
			assert.strictEqual(afterFull, 2 * perConcept, "the full event hashed the two bound concepts");
			assert.strictEqual(bytesHashed, perConcept, "one concept hashed once");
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
			const labelsOf = Effect.map(engine.snapshot(), (graph) => snapshotNodes(graph).map(FactGraph.label));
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

// The tests above bind a digest that matches nothing, so they show what is hashed and recomputed. These bind a concept to
// the digest of its own bytes (what `okfit verify` writes), so a signal served with a digest of other bytes reads wrong.

const R = `${ROOT}/r.md`;
/** The digest of `r.md`'s bytes below; the control test recomputes it, so a rotted constant fails there first. */
const R_DIGEST = "3f9786232703fd70";
const R_TEXT = boundText("R", "Body.", R_DIGEST);

const REAL_SEED = { ...SEED, [R]: R_TEXT };

const humansOf = (...humans: ReadonlyArray<string>) => ({
	...sessionConfig(),
	actors: { humans: humans.map((human) => human as ActorPattern) },
});

const resultOf = (engine: EngineShape) => Effect.map(engine.result(ROOT), Option.getOrThrow);

/** The signal of `r` in the engine's last result for the bundle. */
const signalOfR = (engine: EngineShape) => Effect.map(resultOf(engine), (result) => result.signals.get("r"));

const regive = (engine: EngineShape, software: LoadedProfile, config: ReturnType<typeof sessionConfig>) =>
	engine.dispatch(
		eventOf([givenBundle(inputsAt(ROOT, { config, profile: Option.some(software) }))], {
			validate: [ROOT],
			tier: "full",
		}),
	);

describe("a signal over a real digest", () => {
	it.effect("control: the constant is the digest of the fixture's own bytes", () =>
		Effect.gen(function* () {
			assert.strictEqual(yield* boundTo("R"), R_TEXT);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("current while the bytes are the ones bound, drifted once edited, current again when restored", () => {
		const { state, layer } = counted(REAL_SEED);
		return Effect.gen(function* () {
			const { engine } = yield* started();
			assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
			const edited = yield* edit(engine, R, boundText("R", "Changed body.", R_DIGEST), [ROOT]);
			assert.deepStrictEqual(signalsRecomputed(edited), [keyOf(ROOT, "r.md")]);
			const drifted = yield* signalOfR(engine);
			assert.strictEqual(drifted?.integrity, "drifted");
			assert.strictEqual(drifted?.drift?.reason, "content-changed");
			// The restored bytes are a parse the step has not hashed: a stale digest of the edited bytes would read drifted.
			const before = state.digests;
			yield* edit(engine, R, R_TEXT);
			assert.isAbove(state.digests, before, "the restored bytes are hashed again");
			assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
		}).pipe(Effect.provide(layer));
	});

	it.effect(
		"rebinding the edited bytes to their own digest reads current: the digest is of the bytes of the parse",
		() =>
			Effect.gen(function* () {
				const { engine } = yield* started();
				yield* edit(engine, R, boundText("R", "Another body.", R_DIGEST));
				assert.strictEqual((yield* signalOfR(engine))?.drift?.reason, "content-changed");
				yield* edit(engine, R, yield* boundTo("R", "Another body."));
				assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
			}).pipe(Effect.provide(enginePlatform(REAL_SEED))),
	);

	it.effect("an edit of another concept leaves the bound one current and hashes nothing", () => {
		const { state, layer } = counted(REAL_SEED);
		return Effect.gen(function* () {
			const { engine } = yield* started();
			const afterFull = state.digests;
			yield* edit(engine, A, moduleConcept("A", "More prose."));
			assert.strictEqual(state.digests, afterFull);
			assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
		}).pipe(Effect.provide(layer));
	});

	it.effect("the allow-list is a fact: a human outside it drifts the signal, and no hash is spent on it", () => {
		const { state, layer } = counted(REAL_SEED);
		return Effect.gen(function* () {
			const { engine, software } = yield* started();
			assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
			const afterFull = state.digests;
			yield* regive(engine, software, humansOf("human:other"));
			const refused = yield* signalOfR(engine);
			assert.strictEqual(refused?.integrity, "drifted");
			assert.strictEqual(refused?.drift?.reason, "actor-not-allowed");
			assert.strictEqual(state.digests, afterFull, "no digest is needed for a human the list refuses");
			// The list admits the human again: the digest the step kept answers, no second hash.
			yield* regive(engine, software, humansOf("human:spencer"));
			assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
			assert.strictEqual(state.digests, afterFull);
		}).pipe(Effect.provide(layer));
	});

	it.effect("a list change that newly needs a digest hashes once, and no report holds a signal without it", () => {
		const { state, layer } = counted(REAL_SEED);
		return Effect.gen(function* () {
			const software = yield* softwareProject;
			const engine = yield* makeGivenEngine({ disabledChecks: NO_DRIFT_LINT });
			const config = humansOf("human:other");
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config, profile: Option.some(software) }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const unbound = yield* signalOfR(engine);
			assert.strictEqual(unbound?.drift?.reason, "actor-not-allowed");
			const hashedBefore = state.digests;
			const widened = yield* regive(engine, software, humansOf());
			const now = yield* signalOfR(engine);
			assert.strictEqual(now?.integrity, "current");
			assert.isAbove(state.digests, hashedBefore, "the concept is hashed now that a human entry binds");
			// Every signal reads the list, so each recomputes; one that newly needs a digest (the three bound concepts) recomputes
			// twice: once under the new list, before the step hashed (never published), and once with the digest.
			const files = ["a.md", "b.md", "r.md", "r.md", "v.md", "v.md", "w.md", "w.md"];
			assert.deepStrictEqual(
				signalsRecomputed(widened),
				files.map((file) => keyOf(ROOT, file)),
			);
			// And back: the list refuses the human again, with nothing hashed and the digest kept for the next change.
			const hashed = state.digests;
			yield* regive(engine, software, humansOf("human:other"));
			assert.strictEqual((yield* signalOfR(engine))?.drift?.reason, "actor-not-allowed");
			assert.strictEqual(state.digests, hashed);
		}).pipe(Effect.provide(layer));
	});

	it.effect(
		"content that cannot be hashed is drifted/content-unhashable through the step, and recovers when fixed",
		() => {
			const broken = boundText(JSON.stringify(`x${String.fromCharCode(0xd800)}`), "Body.", R_DIGEST);
			return Effect.gen(function* () {
				const { engine } = yield* started();
				assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
				const typed = yield* edit(engine, R, broken);
				assert.deepStrictEqual(signalsRecomputed(typed), [keyOf(ROOT, "r.md")]);
				const unhashable = yield* signalOfR(engine);
				assert.strictEqual(unhashable?.integrity, "drifted");
				assert.strictEqual(unhashable?.drift?.reason, "content-unhashable");
				assert.deepStrictEqual(unhashable?.drift?.unhashable?.path, ["title"]);
				// An event that moves nothing neither rehashes nor recomputes it: the failure is the kept answer.
				const again = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				assert.deepStrictEqual(signalsRecomputed(again), []);
				assert.strictEqual((yield* signalOfR(engine))?.drift?.reason, "content-unhashable");
				yield* edit(engine, R, R_TEXT);
				assert.strictEqual((yield* signalOfR(engine))?.integrity, "current");
			}).pipe(Effect.provide(enginePlatform(REAL_SEED)));
		},
	);

	it.effect("a renamed document leaves no member under its old name", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const labelsOf = Effect.map(engine.snapshot(), (graph) => snapshotNodes(graph).map(FactGraph.label));
			const old = [`signal[${keyOf(ROOT, "r.md")}]`, `signalInput[${keyOf(ROOT, "r.md")}]`];
			assert.includeMembers(yield* labelsOf, old);
			const fs = yield* FileSystem.FileSystem;
			yield* fs.rename(R, `${ROOT}/s.md`);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			yield* Effect.promise(macrotask);
			const after = yield* labelsOf;
			assert.deepStrictEqual(
				after.filter((label) => old.includes(label)),
				[],
			);
			assert.includeMembers(after, [`signal[${keyOf(ROOT, "s.md")}]`, `signalInput[${keyOf(ROOT, "s.md")}]`]);
			assert.strictEqual(Option.getOrThrow(yield* engine.result(ROOT)).signals.get("s")?.integrity, "current");
		}).pipe(Effect.provide(enginePlatform(REAL_SEED))),
	);

	it.effect(
		"removing a bundle's folder releases its signals, inputs and allow-list, and a bundle of another root keeps its own",
		() =>
			Effect.gen(function* () {
				const { engine } = yield* started([ROOT, OTHER]);
				const held = (root: string) =>
					Effect.map(engine.snapshot(), (graph) =>
						snapshotNodes(graph)
							.filter((node) => ["signal", "signalInput", "humans"].includes(node.name))
							.filter((node) => node.key === root || node.key?.startsWith(`${root}\0`) === true)
							.map(FactGraph.label),
					);
				assert.isAbove((yield* held(ROOT)).length, 0);
				assert.isAbove((yield* held(OTHER)).length, 0);
				yield* engine.dispatch(eventOf([bundleDropped()], { validate: "none" }));
				yield* Effect.promise(macrotask);
				assert.deepStrictEqual(yield* held(ROOT), []);
				assert.isAbove((yield* held(OTHER)).length, 0);
			}).pipe(Effect.provide(enginePlatform(REAL_SEED))),
	);
});

describe("ownParse", () => {
	const conceptOf = (text: string): LoadedConcept => {
		const concept = Bundle.parseFile("x.md", text).concept;
		if (concept === undefined) return assert.fail("the fixture is not a concept");
		return concept;
	};

	it("takes the parse when it is the bundle's concept re-made, and the bundle's own when it is not", () => {
		const assembled = conceptOf(moduleConcept("X"));
		const remade = LoadedConcept.make({ ...assembled });
		assert.strictEqual(ownParse(remade, assembled), remade);
		assert.strictEqual(ownParse(undefined, assembled), assembled);
		// A parse of other bytes is never taken, whatever else it shares with the concept.
		const other = conceptOf(moduleConcept("X", "Other body."));
		assert.strictEqual(ownParse(other, assembled), assembled);
		const sameDocument = LoadedConcept.make({ ...assembled, frontmatter: other.frontmatter });
		assert.strictEqual(ownParse(sameDocument, assembled), assembled);
	});
});
