import { assert, describe, it } from "@effect/vitest";
import type { ParsedFile } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Effect, FileSystem } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";

// A document removed from the graph and asked for again is the same node by name and key, so the id the runner keys its
// watches by (`FactGraph.nodeId`) is the first one's: what the runner kept for that id must not outlive the document.
// Each test removes a document, adds it back with another title and reads the findings a title-dependent check gave.

const A = `${ROOT}/a.md`;
const C = `${ROOT}/c.md`;
const SEED = { [A]: moduleConcept("A"), [`${ROOT}/b.md`]: moduleConcept("B") };

/** A document-scope check whose finding names the title the document has now. */
const titled = () =>
	probe({
		id: "titled",
		code: "footnote-undefined",
		scope: "document",
		reads: { document: Facts.Document },
		give: ({ file, values }) => [
			finding(
				file ?? "",
				"footnote-undefined",
				`title ${(values.document as ParsedFile).concept?.frontmatter.title ?? "none"}`,
			),
		],
	});

const messagesOf = (engine: EngineShape, file: string) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (byFile) =>
		(byFile.get(file) ?? []).filter(({ code }) => code === "footnote-undefined").map(({ message }) => message),
	);

const at = (engine: EngineShape, tier: "edit" | "full", changes: Parameters<typeof eventOf>[0] = []) =>
	engine.dispatch(eventOf(changes, { validate: [ROOT], tier }));

describe("a document removed and added back with other text", () => {
	it.effect("reruns its checks on the next full event and leaves none of the old findings", () => {
		const check = titled();
		return Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [check.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			yield* at(engine, "full");
			// Control: the check ran for both documents and its finding is there to be read.
			assert.deepStrictEqual(check.runs, ["a.md", "b.md"]);
			assert.deepStrictEqual(yield* messagesOf(engine, "a.md"), ["title A"]);

			yield* fs.remove(A);
			yield* at(engine, "full");
			assert.deepStrictEqual(yield* messagesOf(engine, "a.md"), []);

			yield* fs.writeFileString(A, moduleConcept("A again"));
			yield* at(engine, "full");
			assert.deepStrictEqual(check.runs, ["a.md", "b.md", "a.md"]);
			assert.deepStrictEqual(yield* messagesOf(engine, "a.md"), ["title A again"]);
			assert.deepStrictEqual(yield* messagesOf(engine, "b.md"), ["title B"]);
		}).pipe(Effect.provide(enginePlatform(SEED)));
	});

	it.effect("reruns its checks on an edit event when a buffer is closed and opened again with another title", () => {
		const check = titled();
		return Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [check.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			yield* at(engine, "full");
			yield* at(engine, "edit", [{ _tag: "DocumentOpened", path: C, text: moduleConcept("C one") }]);
			assert.deepStrictEqual(yield* messagesOf(engine, "c.md"), ["title C one"]);

			yield* at(engine, "edit", [{ _tag: "DocumentClosed", path: C }]);
			assert.deepStrictEqual(yield* messagesOf(engine, "c.md"), []);

			yield* at(engine, "edit", [{ _tag: "DocumentOpened", path: C, text: moduleConcept("C two") }]);
			assert.deepStrictEqual(yield* messagesOf(engine, "c.md"), ["title C two"]);
			assert.deepStrictEqual(check.runs.filter((file) => file === "c.md").length, 2);
		}).pipe(Effect.provide(enginePlatform(SEED)));
	});
});
