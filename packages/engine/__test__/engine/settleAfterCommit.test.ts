import { assert, it } from "@effect/vitest";
import { Facts } from "@okfit/core";
import { Effect } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { snapshotNodes } from "../utils/factGraph.js";

// The engine tells the runner a run's changes are committed (`runner.settle`) in the block that commits them, after
// `facts.commit`. The runner reads the result as the graph holds it, so a `settle` that came first would read the
// result the run replaces: the pair would stay in question after its new result is in. This pins the order from outside
// the runner: the graph's own revisions say the result was committed, and the next edit has nothing left to ask.
// The revision check pins that a commit happened at all; the count of pairs the next edit examines is what a `settle`
// moved before the commit turns red (the pair is still in question), so both assertions are kept.

const A = `${ROOT}/a.md`;

const started = () =>
	Effect.gen(function* () {
		const per = probe({
			id: "per",
			code: "footnote-undefined",
			scope: "document",
			reads: { document: Facts.Document },
			give: ({ file }) => [finding(file ?? "", "footnote-undefined", "found")],
		});
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [per.check] });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

const edit = (engine: EngineShape, text: string) =>
	engine.dispatch(eventOf([{ _tag: "DocumentChanged" as const, path: A, text }], { validate: [ROOT], tier: "edit" }));

/** The revision of the stored result of the `per` check for `a.md`, as the graph says it. */
const resultRevision = (engine: EngineShape) =>
	Effect.gen(function* () {
		const nodes = (yield* engine.snapshot())
			.pipe(snapshotNodes)
			.filter((node) => node.name === "result" && node.key?.startsWith("per\0") === true && node.key.endsWith("a.md"));
		assert.strictEqual(nodes.length, 1, "one stored result for the pair");
		return nodes[0]?.revision ?? -1;
	});

const examined = (engine: EngineShape) => Effect.map(engine.runnerStats(), (stats) => stats.examined);

it.effect("an edit's result is committed, and its pair is current once the event ends", () =>
	Effect.gen(function* () {
		const engine = yield* started();
		const before = yield* resultRevision(engine);
		assert.isAbove(before, 0, "control: the full event committed the first result");

		const ran = yield* edit(engine, moduleConcept("A", "Other prose."));
		assert.strictEqual(ran.checkRuns.length, 1, "control: the edit ran its document's check");
		const committed = yield* resultRevision(engine);
		assert.isAbove(committed, before, "the run's result is in the graph: the commit moved its revision");

		// Current: an edit that moves nothing finds no pair in question, and commits nothing.
		const seen = yield* examined(engine);
		const again = yield* edit(engine, moduleConcept("A", "Other prose."));
		assert.strictEqual(again.checkRuns.length, 0);
		assert.strictEqual((yield* examined(engine)) - seen, 0, "no pair was left in question");
		assert.strictEqual(yield* resultRevision(engine), committed);
	}).pipe(Effect.provide(enginePlatform({ [A]: moduleConcept("A", "Prose.") }))),
);
