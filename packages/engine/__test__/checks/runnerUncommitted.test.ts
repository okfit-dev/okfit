import { assert, it } from "@effect/vitest";
import { Bundle, Facts } from "@okfit/core";
import { Context, Effect, Option } from "effect";
import { makeRunner } from "../../src/checks/runner.js";
import { makeDocuments } from "../../src/engine/documents.js";
import { make as makeFactGraph } from "../../src/facts/FactGraph.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import { NOW, enginePlatform, inputsAt } from "../utils/engine.js";

const A = `${ROOT}/a.md`;

/**
 * A run whose changes the caller never commits (the fiber that asked was interrupted between the run and the commit)
 * must leave the pair owed: the result it made was lost, so the stored one is not current.
 */
it.effect("a run whose result is never committed leaves the pair owed on the next edit", () =>
	Effect.gen(function* () {
		const per = probe({
			id: "per",
			code: "footnote-undefined",
			scope: "document",
			reads: { document: Facts.Document },
			give: ({ file, values }) => [
				finding(
					file ?? "",
					"footnote-undefined",
					JSON.stringify(values).includes("Other prose") ? "new text" : "old text",
				),
			],
		});
		const read = yield* Bundle.read({ root: ROOT });
		const facts = makeFactGraph();
		const documents = makeDocuments(facts);
		const inputs = facts.source("inputs", Option.some(inputsAt(ROOT, { config: sessionConfig() })));
		const runner = makeRunner({
			facts,
			documents,
			checks: [per.check],
			context: Context.empty() as never,
			inputsOf: () => inputs,
		});
		facts.commit(documents.commitRead(ROOT, read));
		const files = [...(documents.files(ROOT) ?? [])];
		const event = { now: NOW, refresh: false };
		// Settle to the steady state: nothing is owed on an edit.
		for (let i = 0; i < 3; i++) {
			const owedNow = runner.due(ROOT, "edit", files, event);
			facts.commit(yield* runner.run(owedNow, NOW));
			runner.settle(owedNow);
			runner.diagnosticsOf(ROOT, "edit");
		}
		assert.strictEqual(runner.due(ROOT, "edit", files, event).length, 0);

		// A keystroke owes the document's pair.
		facts.commit(
			documents.commitFiles(ROOT, [{ file: "a.md", text: moduleConcept("A", "Other prose, longer.") } as never]),
		);
		const owed = runner.due(ROOT, "edit", files, event);
		assert.strictEqual(owed.length, 1);

		// The run is made and dropped, never committed (nor settled: the engine settles in the block that commits).
		yield* runner.run(owed, NOW);
		assert.strictEqual(runner.due(ROOT, "edit", files, event).length, 1, "still owed on the next edit");
		assert.deepStrictEqual(
			runner.diagnosticsOf(ROOT, "edit").map((d) => d.message),
			["old text"],
		);

		// Committing the run settles it, and serves the new text.
		const again = runner.due(ROOT, "edit", files, event);
		facts.commit(yield* runner.run(again, NOW));
		runner.settle(again);
		assert.strictEqual(runner.due(ROOT, "edit", files, event).length, 0);
		assert.deepStrictEqual(
			runner.diagnosticsOf(ROOT, "edit").map((d) => d.message),
			["new text"],
		);
	}).pipe(Effect.provide(enginePlatform({ [A]: moduleConcept("A", "Prose.") }))),
);
