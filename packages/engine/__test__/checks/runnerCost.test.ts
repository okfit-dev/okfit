import { assert, describe, it } from "@effect/vitest";
import { Facts } from "@okfit/core";
import { Effect } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";

// What an event costs the check runner, counted and never timed: the stored results it examined (to decide what is owed, to
// assemble the report, to drop one). An edit's count follows what moved, so the same edit over a bigger bundle examines the
// same results. The counter is the runner's own (`Runner.stats`), read through the engine as the fact graph's walk stats are.

const path = (index: number) => `${ROOT}/d${index}.md`;

const bundleOf = (documents: number) =>
	Object.fromEntries(
		Array.from({ length: documents }, (_, index) => [path(index), moduleConcept(`D${index}`, "Some prose.")]),
	);

/** An engine over the bundle the platform holds and one check of each kind, validated once on the `full` tier. */
const started = () =>
	Effect.gen(function* () {
		const perDocument = probe({
			id: "per-document",
			code: "footnote-undefined",
			scope: "document",
			reads: { document: Facts.Document },
			give: ({ file }) => (file === "d0.md" ? [finding("d0.md", "footnote-undefined", "d0 has one")] : []),
		});
		const perLinks = probe({
			id: "per-links",
			code: "footnote-source-unknown",
			scope: "document",
			reads: { targets: Facts.LinkTargets },
		});
		const perBundle = probe({
			id: "per-bundle",
			code: "missing-index",
			scope: "bundle",
			reads: { layout: Facts.Layout },
		});
		const kept = probe({
			id: "kept",
			code: "stale",
			scope: "document",
			kind: "opaque",
			reads: { document: Facts.Document },
		});
		const engine = yield* makeGivenEngine(
			{ disabledChecks: NO_GIT_CHECKS },
			{ checks: [perDocument.check, perLinks.check, perBundle.check, kept.check] },
		);
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

/** What one event examined, and what it ran. */
const costOf = (engine: EngineShape, event: Parameters<typeof eventOf>[0], tier: "edit" | "full") =>
	Effect.gen(function* () {
		const before = (yield* engine.runnerStats()).examined;
		const outcome: EventOutcome = yield* engine.dispatch(eventOf(event, { validate: [ROOT], tier }));
		const examined = (yield* engine.runnerStats()).examined - before;
		return { examined, runs: outcome.checkRuns.length };
	});

const edit = (text: string) => [{ _tag: "DocumentChanged" as const, path: path(0), text }];

const SIZES = [8, 64] as const;

describe("what an event costs the check runner", () => {
	it.effect("a prose edit examines the same stored results over 8 documents as over 64", () =>
		Effect.gen(function* () {
			const costs = [];
			for (const size of SIZES) {
				const engine = yield* started().pipe(Effect.provide(enginePlatform(bundleOf(size))));
				costs.push(yield* costOf(engine, edit(moduleConcept("D0", "Other prose.")), "edit"));
			}
			// Control: the edit ran its document's check and nothing else.
			assert.deepStrictEqual(
				costs.map(({ runs }) => runs),
				[1, 1],
			);
			assert.strictEqual(costs[0]?.examined, costs[1]?.examined);
			// What it examined is the edited document's pairs and the results they stored, a handful.
			assert.isAtMost(costs[1]?.examined ?? Number.POSITIVE_INFINITY, 6);
		}),
	);

	it.effect("an edit that moves the link targets examines what reads them: the runs it owes, and no more", () =>
		Effect.gen(function* () {
			const costs = [];
			for (const size of SIZES) {
				const engine = yield* started().pipe(Effect.provide(enginePlatform(bundleOf(size))));
				costs.push(yield* costOf(engine, edit(moduleConcept("D0", "## A new heading\n\nSome prose.")), "edit"));
			}
			// Every document's check that reads the link targets is owed, and the edited document's own check as well.
			assert.deepStrictEqual(
				costs.map(({ runs }) => runs),
				SIZES.map((size) => size + 1),
			);
			for (const { examined, runs } of costs) assert.isAtMost(examined, 2 * runs + 4);
		}),
	);

	it.effect("a `full` event asks about every pair: the count grows with the bundle, so the counter can fail", () =>
		Effect.gen(function* () {
			const costs = [];
			for (const size of SIZES) {
				const engine = yield* started().pipe(Effect.provide(enginePlatform(bundleOf(size))));
				costs.push(yield* costOf(engine, [], "full"));
			}
			assert.isAbove(costs[1]?.examined ?? 0, 4 * (costs[0]?.examined ?? 0));
		}),
	);

	it.effect("an event that moves nothing a check reads examines nothing", () =>
		Effect.gen(function* () {
			const engine = yield* started().pipe(Effect.provide(enginePlatform(bundleOf(8))));
			const cost = yield* costOf(engine, edit(moduleConcept("D0", "Some prose.")), "edit");
			assert.deepStrictEqual(cost, { examined: 0, runs: 0 });
		}),
	);
});
