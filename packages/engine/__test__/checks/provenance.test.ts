import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { Effect } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	committing,
	directDiagnostics,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
} from "../utils/engine.js";
import type { HistoryCalls } from "../utils/provenance.js";
import { COMMITTED_AT, committedTree, digestDriftedConcept, unmigratedConcept } from "../utils/provenance.js";

// Provenance as two registered checks, both per document: the body digest (memoized, runs on a keystroke) and the git
// history (memoized and requiring git: it runs on a full event when its document or the repository's revision moved, and
// keeps its last result through a keystroke).

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;

/** The provenance runs of an event: `broken-links` runs beside them and is not this file's subject. */
const ran = (outcome: EventOutcome) =>
	outcome.checkRuns
		.filter(({ id }) => id.startsWith("generated-at-drift"))
		.map(({ id, file }) => `${id}:${file ?? ""}`);
const BODY = "generated-at-drift-body";
const GIT = "generated-at-drift-git";

const drifts = (engine: EngineShape, file: string) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (byFile) =>
		(byFile.get(file) ?? []).filter(({ code }) => code === "generated-at-drift").map(({ message }) => message),
	);

/** The session config with the drift lint on: `sessionConfig` turns it off. */
const CONFIG = sessionConfig({ generated_at_drift: "warn" });

/** An engine with the root added and validated once on the full tier. */
const started = Effect.gen(function* () {
	const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
	yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: CONFIG }))]);
	const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
	return { engine, first };
});

describe("provenance as checks", () => {
	describe("in a repository", () => {
		const SEED = { [A]: unmigratedConcept("A"), [B]: digestDriftedConcept("B") };
		const calls: HistoryCalls = { count: 0 };
		const tree = committedTree(SEED, calls);
		const platform = enginePlatform(SEED, tree);

		it.effect("a keystroke does not run gitCheck; save does", () =>
			Effect.gen(function* () {
				calls.count = 0;
				const { engine, first } = yield* started;
				// The first full event runs both for each document.
				assert.deepStrictEqual(ran(first), [`${BODY}:a.md`, `${BODY}:b.md`, `${GIT}:a.md`, `${GIT}:b.md`]);
				assert.strictEqual(calls.count, 1); // control: the git history is read, for a.md alone (b.md records a digest)
				const keystroke = yield* engine.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: A, text: unmigratedConcept("A", "2021-01-01T00:00:00Z") }], {
						validate: [ROOT],
						tier: "edit",
					}),
				);
				assert.deepStrictEqual(ran(keystroke), [`${BODY}:a.md`]);
				assert.strictEqual(calls.count, 1);
				// The git revision did not move, but a full event moves the disk the check reads (`requires` names both): each
				// document is owed.
				const save = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				assert.deepStrictEqual(ran(save), [`${GIT}:a.md`, `${GIT}:b.md`]);
				// The check ran again, but `GitFacts` kept the path's history for this revision, so git was not asked twice.
				assert.strictEqual(calls.count, 1);
				// And a second save, with nothing edited, reads the disk again and still asks git nothing.
				const again = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				assert.deepStrictEqual(ran(again), [`${GIT}:a.md`, `${GIT}:b.md`]);
				assert.strictEqual(calls.count, 1);
			}).pipe(Effect.provide(platform)),
		);

		it.effect("gitCheck's last result stays through a keystroke in another file", () =>
			Effect.gen(function* () {
				const { engine } = yield* started;
				const before = yield* drifts(engine, "a.md");
				assert.lengthOf(before, 1);
				assert.include(before[0] ?? "", "the last body change was 2026-06-01T08:00:00Z");
				// A keystroke in b.md: tier 2 does not run, and what it said about a.md stays.
				const keystroke = yield* engine.dispatch(
					eventOf([{ _tag: "DocumentChanged", path: B, text: `${digestDriftedConcept("B")}\nMore prose.\n` }], {
						validate: [ROOT],
						tier: "edit",
					}),
				);
				assert.deepStrictEqual(ran(keystroke), [`${BODY}:b.md`]);
				assert.deepStrictEqual(yield* drifts(engine, "a.md"), before);
				// Tier 1 reports on the keystroke, with no git involved.
				const digested = yield* drifts(engine, "b.md");
				assert.lengthOf(digested, 1);
				assert.include(digested[0] ?? "", "the body has changed since generated.at was last stamped");
			}).pipe(Effect.provide(platform)),
		);

		describe("a kept git finding and the file a keystroke edits", () => {
			const BOTH = { [A]: unmigratedConcept("A"), [B]: unmigratedConcept("B") };
			const both = enginePlatform(BOTH, committedTree(BOTH, { count: 0 }));
			/** The git finding of a file with the line its range starts at. */
			const gitFinding = (engine: EngineShape, file: string) =>
				Effect.map(engine.bundleDiagnostics(ROOT), (byFile) =>
					(byFile.get(file) ?? []).filter(({ code }) => code === "generated-at-drift").map(({ range }) => range?.line),
				);

			it.effect(
				"a keystroke in a file withholds its kept finding and keeps the other files' until the next full event",
				() =>
					Effect.gen(function* () {
						const { engine } = yield* started;
						const [a0] = yield* gitFinding(engine, "a.md");
						const [b0] = yield* gitFinding(engine, "b.md");
						assert.isNumber(a0);
						assert.isNumber(b0);
						// Lines above `generated:` move the finding's range: a.md as the editor holds it now is not the text git was read for.
						const moved = unmigratedConcept("A").replace("title: A\n", "title: A\ndescription: one\ndraft: no\n");
						const keystroke = yield* engine.dispatch(
							eventOf([{ _tag: "DocumentChanged", path: A, text: moved }], { validate: [ROOT], tier: "edit" }),
						);
						assert.deepStrictEqual(ran(keystroke), [`${BODY}:a.md`]);
						assert.deepStrictEqual(yield* gitFinding(engine, "a.md"), []);
						assert.deepStrictEqual(yield* gitFinding(engine, "b.md"), [b0]);
						// Save: the git check runs again over the text in the buffer, and a.md's finding is back at its new range.
						const save = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
						assert.deepStrictEqual(ran(save), [`${GIT}:a.md`, `${GIT}:b.md`]);
						const [a1] = yield* gitFinding(engine, "a.md");
						assert.isNumber(a1);
						assert.isAbove(a1 ?? 0, a0 ?? 0);
						assert.deepStrictEqual(yield* gitFinding(engine, "b.md"), [b0]);
					}).pipe(Effect.provide(both)),
			);
		});

		describe("a git run that failed", () => {
			const ONE = { [A]: unmigratedConcept("A") };
			const failing: HistoryCalls = { count: 0, failFirst: 1 };
			const flaky = enginePlatform(ONE, committedTree(ONE, failing));
			const failureOf = (engine: EngineShape) =>
				Effect.map(engine.bundleDiagnostics(ROOT), (byFile) =>
					(byFile.get("a.md") ?? []).filter(({ message }) => message.includes(`check "${GIT}" failed`)),
				);

			it.effect("is owed again on the next full event, and on no edit event", () =>
				Effect.gen(function* () {
					failing.count = 0;
					const { engine, first } = yield* started;
					assert.deepStrictEqual(ran(first), [`${BODY}:a.md`, `${GIT}:a.md`]);
					assert.lengthOf(yield* failureOf(engine), 1);
					// A keystroke asks no git check, and the failure is kept for the file it did not edit.
					const keystroke = yield* engine.dispatch(
						eventOf([{ _tag: "DocumentOpened", path: B, text: unmigratedConcept("B") }], {
							validate: [ROOT],
							tier: "edit",
						}),
					);
					assert.deepStrictEqual(
						ran(keystroke).filter((entry) => entry.startsWith(GIT)),
						[],
					);
					assert.lengthOf(yield* failureOf(engine), 1);
					// The next full event runs it again, with nothing edited and git's revision unmoved: git answers, the failure goes.
					const save = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
					assert.deepStrictEqual(
						ran(save).filter((entry) => entry.startsWith(GIT)),
						[`${GIT}:a.md`, `${GIT}:b.md`],
					);
					assert.deepStrictEqual(yield* failureOf(engine), []);
					assert.isAbove(failing.count, 1);
					// The check reads the disk too, so every full event runs it again, a result that succeeded included; but git's
					// own answers are kept for its unmoved revision, so the rerun asks git nothing more.
					const asked = failing.count;
					const again = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
					assert.deepStrictEqual(ran(again), [`${GIT}:a.md`, `${GIT}:b.md`]);
					assert.strictEqual(failing.count, asked);
					assert.deepStrictEqual(yield* failureOf(engine), []);
				}).pipe(Effect.provide(flaky)),
			);
		});

		it.effect("the engine's report equals what `run` gives, per file", () =>
			Effect.gen(function* () {
				const { engine } = yield* started;
				const direct = yield* directDiagnostics(inputsAt(ROOT, { config: CONFIG }), "full");
				const mine = yield* engine.bundleDiagnostics(ROOT);
				assert.deepStrictEqual(
					[...mine].map(([file, list]) => [file, list.map(({ code, message }) => `${code}:${message}`)]),
					[...direct].map(([file, list]) => [file, list.map(({ code, message }) => `${code}:${message}`)]),
				);
				assert.isAbove(mine.size, 0);
			}).pipe(Effect.provide(platform)),
		);
	});

	describe("outside git", () => {
		const SEED = { [A]: unmigratedConcept("A"), [B]: digestDriftedConcept("B") };
		const platform = enginePlatform(SEED, { git: Git.layerNotARepository() });

		it.effect("the engine reports the tier-1 finding and no tier-2 one", () =>
			Effect.gen(function* () {
				const { engine, first } = yield* started;
				assert.deepStrictEqual(ran(first), [`${BODY}:a.md`, `${BODY}:b.md`, `${GIT}:a.md`, `${GIT}:b.md`]);
				assert.deepStrictEqual(yield* drifts(engine, "a.md"), []);
				// No diagnostic anywhere names the git check: a bundle outside git is not a failure of it.
				const files = yield* engine.bundleDiagnostics(ROOT);
				assert.isFalse([...files.values()].flat().some(({ message }) => message.includes(GIT)));
				const found = yield* drifts(engine, "b.md");
				assert.lengthOf(found, 1);
				assert.include(found[0] ?? "", "the body has changed since generated.at was last stamped");
				assert.notInclude(found[0] ?? "", COMMITTED_AT);
				// The same report as `run`'s, which does not throw tier 1 away.
				const direct = yield* directDiagnostics(inputsAt(ROOT, { config: CONFIG }), "full");
				assert.deepStrictEqual(
					(direct.get("b.md") ?? []).filter(({ code }) => code === "generated-at-drift").map(({ message }) => message),
					found,
				);
			}).pipe(Effect.provide(platform)),
		);
	});
});
