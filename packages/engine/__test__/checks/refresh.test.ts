import { assert, describe, it } from "@effect/vitest";
import { SpanCapture } from "@effected/plugin/testing";
import type { RefreshAnswer, RefreshPolicy } from "@okfit/core";
import { Check, Facts } from "@okfit/core";
import { DateTime, Duration, Effect, Option } from "effect";
import type { EngineExtra, EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import {
	NOW,
	NO_GIT_CHECKS,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	validatedOf,
} from "../utils/engine.js";

// The refresh policies of an opaque check and the refresh request, driven through `dispatch`: which opaque checks an event
// reran (`checkRuns`) with the clock moved through the event's `now`, and the `Check.run` span of each run.

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;

const SEED = {
	[A]: moduleConcept("A", "See [B](b.md#intro)."),
	[B]: moduleConcept("B", "## Intro\n\nText."),
};

/** `NOW` moved on by `minutes`. */
const after = (minutes: number) => DateTime.add(NOW, { minutes });

/** One event on the shared root, `minutes` after the engine started. */
const validateRoot = (
	engine: EngineShape,
	tier: "edit" | "full",
	minutes: number,
	changes: Parameters<typeof eventOf>[0] = [],
	refresh?: boolean,
) =>
	engine.dispatch({
		...eventOf(changes, { validate: [ROOT], tier }),
		now: after(minutes),
		...(refresh === undefined ? {} : { refresh }),
	});

/** An engine over `extra` with the shared root added and validated once, on the `full` tier, at `NOW`. */
const started = (extra: EngineExtra) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, extra);
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

/** A bundle-scope opaque check that reads nothing and runs under `refresh`. */
const opaqueAt = (id: string, code: string, refresh: RefreshPolicy) =>
	probe({ id, code, scope: "bundle", reads: {}, kind: "opaque", refresh });

const ran = (outcome: EventOutcome) => outcome.checkRuns.map(({ id, file }) => `${id}:${file ?? ""}`);

describe("an opaque check's refresh policy", () => {
	it.effect("maxAge reuses a result younger than it and reruns an older one", () =>
		Effect.gen(function* () {
			const opaque = opaqueAt("aged", "footnote-undefined", { maxAge: Duration.minutes(10) });
			const engine = yield* started({ checks: [opaque.check] });
			assert.deepStrictEqual(opaque.runs, [""]);
			// Control: the check does rerun, so the reuse below is the policy's.
			const young = yield* validateRoot(engine, "full", 9);
			assert.deepStrictEqual(ran(young), []);
			assert.deepStrictEqual(opaque.runs, [""]);
			const exact = yield* validateRoot(engine, "full", 10);
			assert.deepStrictEqual(ran(exact), ["aged:"]);
			assert.deepStrictEqual(opaque.runs, ["", ""]);
			// The age is counted from the run that made the stored result, not from the first one.
			const next = yield* validateRoot(engine, "full", 19);
			assert.deepStrictEqual(ran(next), []);
			const last = yield* validateRoot(engine, "full", 20);
			assert.deepStrictEqual(ran(last), ["aged:"]);
			assert.strictEqual(last.checkRuns[0]?.reason, "maxAge elapsed");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("maxAge never reruns a check on an edit-tier event, whatever its age", () =>
		Effect.gen(function* () {
			const opaque = opaqueAt("aged", "footnote-undefined", { maxAge: Duration.minutes(10) });
			const engine = yield* started({ checks: [opaque.check] });
			const typed = yield* validateRoot(engine, "edit", 60);
			assert.deepStrictEqual(ran(typed), []);
			const full = yield* validateRoot(engine, "full", 60);
			assert.deepStrictEqual(ran(full), ["aged:"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"a policy check reading a fact reuses while it answers reuse, and a change to that fact re-asks without forcing",
		() =>
			Effect.gen(function* () {
				const asked: Array<{ readonly targets: unknown; readonly age: number }> = [];
				let answer: boolean | RefreshAnswer = Check.reuse("offline");
				const opaque = opaqueAt("policy", "footnote-undefined", {
					reads: { targets: Facts.LinkTargets },
					check: ({ values, age }) => {
						asked.push({ targets: values.targets, age: Duration.toMillis(age) });
						return answer;
					},
				});
				const engine = yield* started({ checks: [opaque.check] });
				assert.deepStrictEqual(opaque.runs, [""]);
				// Nothing was stored when the first event ran, so nothing was asked.
				assert.strictEqual(asked.length, 0);
				const quiet = yield* validateRoot(engine, "full", 5);
				assert.deepStrictEqual(ran(quiet), []);
				assert.strictEqual(asked.length, 1);
				assert.strictEqual(asked[0]?.age, 5 * 60_000);
				// A heading moved: the facts the policy reads changed, so it is asked again with them, and it still says reuse.
				const moved = yield* validateRoot(engine, "full", 6, [
					{ _tag: "DocumentOpened", path: B, text: moduleConcept("B", "## Renamed\n\nText.") },
				]);
				assert.deepStrictEqual(ran(moved), []);
				assert.strictEqual(asked.length, 2);
				assert.notStrictEqual(asked[1]?.targets, asked[0]?.targets);
				// Only its own answer reruns the check, and the answer's reason is the run's.
				answer = Check.refresh("ttl elapsed");
				const forced = yield* validateRoot(engine, "full", 7);
				assert.deepStrictEqual(ran(forced), ["policy:"]);
				assert.strictEqual(forced.checkRuns[0]?.reason, "ttl elapsed");
				assert.isTrue(forced.checkRuns[0]?.refresh);
				// A bare `true` is a refresh with no reason, and `false` a reuse.
				answer = true;
				const bare = yield* validateRoot(engine, "full", 8);
				assert.deepStrictEqual(ran(bare), ["policy:"]);
				assert.isUndefined(bare.checkRuns[0]?.reason);
				answer = false;
				assert.deepStrictEqual(ran(yield* validateRoot(engine, "full", 9)), []);
			}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a policy that throws reruns the check, and its result carries a diagnostic naming the failure", () =>
		Effect.gen(function* () {
			const opaque = probe({
				id: "throwing",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				kind: "opaque",
				give: () => [finding("", "footnote-undefined", "own finding")],
				refresh: {
					reads: {},
					check: () => {
						throw new Error("policy broke");
					},
				},
			});
			const engine = yield* started({ checks: [opaque.check] });
			// Control: nothing was asked on the first event, so only the run's own finding is there.
			const first = yield* validateRoot(engine, "edit", 0);
			assert.deepStrictEqual(
				(validatedOf(first.bundles.get(ROOT)).current.get("") ?? []).map(({ message }) => message),
				["own finding"],
			);
			const outcome = yield* validateRoot(engine, "full", 1);
			assert.deepStrictEqual(ran(outcome), ["throwing:"]);
			assert.include(outcome.checkRuns[0]?.reason ?? "", "policy broke");
			// The run went on, so the check's own finding stays, and the failure follows it: one finding under the check's first
			// code, at that code's configured severity.
			const published = validatedOf(outcome.bundles.get(ROOT)).current.get("") ?? [];
			assert.deepStrictEqual(
				published.map(({ code, severity, message }) => `${code}:${severity}:${message}`),
				[
					"footnote-undefined:warning:own finding",
					'footnote-undefined:warning:check "throwing" refresh policy failed: policy broke',
				],
			);
			// The failure is a stored result like any other: a keystroke keeps it.
			const typed = yield* validateRoot(engine, "edit", 2, [
				{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "Typed.") },
			]);
			assert.strictEqual((validatedOf(typed.bundles.get(ROOT)).current.get("") ?? []).length, 2);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an answer that is none reruns the check as a policy that throws does, a rejected promise among them", () =>
		Effect.gen(function* () {
			let answer: () => unknown = () => undefined;
			const opaque = opaqueAt("odd", "footnote-undefined", { reads: {}, check: () => answer() as boolean });
			const engine = yield* started({ checks: [opaque.check] });
			for (const [minute, [given, says]] of [
				[() => Promise.reject(new Error("late")), "it answered a promise"],
				[() => "often", "neither"],
				[() => null, "neither"],
			].entries() as Iterable<[number, [() => unknown, string]]>) {
				answer = given;
				const outcome = yield* validateRoot(engine, "full", minute + 1);
				assert.deepStrictEqual(ran(outcome), ["odd:"]);
				const [found] = validatedOf(outcome.bundles.get(ROOT)).current.get("") ?? [];
				assert.include(found?.message, 'check "odd" refresh policy failed: ');
				assert.include(found?.message, says);
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a stored policy failure is due on the next full event, whatever the policy then answers", () =>
		Effect.gen(function* () {
			let throwing = true;
			const opaque = probe({
				id: "recovering",
				code: "footnote-undefined",
				scope: "bundle",
				reads: {},
				kind: "opaque",
				give: () => [finding("", "footnote-undefined", "own finding")],
				refresh: {
					reads: {},
					check: () => {
						if (throwing) throw new Error("policy broke");
						return Check.reuse("fine now");
					},
				},
			});
			const engine = yield* started({ checks: [opaque.check] });
			const messages = (outcome: EventOutcome) =>
				(validatedOf(outcome.bundles.get(ROOT)).current.get("") ?? []).map(({ message }) => message);
			const broke = yield* validateRoot(engine, "full", 1);
			assert.deepStrictEqual(ran(broke), ["recovering:"]);
			assert.strictEqual(messages(broke).length, 2);
			// The policy answers keep again: the stored failure is not a result worth keeping, so the check runs once more.
			throwing = false;
			const fixed = yield* validateRoot(engine, "full", 2);
			assert.deepStrictEqual(ran(fixed), ["recovering:"]);
			assert.deepStrictEqual(messages(fixed), ["own finding"]);
			// Control: with no failure stored, the policy's keep is honoured.
			assert.deepStrictEqual(ran(yield* validateRoot(engine, "full", 3)), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a result stamped after the event's clock is due, whatever the policy says", () =>
		Effect.gen(function* () {
			const asked: Array<number> = [];
			const aged = opaqueAt("aged", "footnote-undefined", { maxAge: Duration.hours(6) });
			const policy = opaqueAt("policy", "footnote-source-unknown", {
				reads: {},
				check: ({ age }) => {
					asked.push(Duration.toMillis(age));
					return Check.reuse("fresh");
				},
			});
			const engine = yield* started({ checks: [aged.check, policy.check] });
			// Control: at the stamp's own instant and a minute on, both keep their results.
			assert.deepStrictEqual(ran(yield* validateRoot(engine, "full", 1)), []);
			// The clock moved back: the results were made in the future, so their age is no age at all.
			const behind = yield* validateRoot(engine, "full", -5);
			assert.deepStrictEqual(ran(behind), ["aged:", "policy:"]);
			assert.deepStrictEqual(
				behind.checkRuns.map(({ refresh, reason }) => [refresh, reason]),
				[
					[true, "the clock is behind the last run"],
					[true, "the clock is behind the last run"],
				],
			);
			// The policy function is not asked an age that is not one.
			assert.deepStrictEqual(asked, [60_000]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit to the check's own reads reruns it regardless of age", () =>
		Effect.gen(function* () {
			const opaque = probe({
				id: "reading",
				code: "footnote-undefined",
				scope: "document",
				reads: { document: Facts.Document },
				kind: "opaque",
				refresh: { maxAge: Duration.hours(6) },
			});
			const engine = yield* started({ checks: [opaque.check] });
			assert.deepStrictEqual(opaque.runs, ["a.md", "b.md"]);
			// The keystroke runs nothing, an opaque check being left to a full event.
			const typed = yield* validateRoot(engine, "edit", 1, [
				{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "See [B](b.md#intro). More.") },
			]);
			assert.deepStrictEqual(ran(typed), []);
			// The result is a minute old and the policy says six hours; the document it read moved, so that run is owed.
			const full = yield* validateRoot(engine, "full", 1);
			assert.deepStrictEqual(ran(full), ["reading:a.md"]);
			assert.isFalse(full.checkRuns[0]?.refresh);
			assert.deepStrictEqual(ran(yield* validateRoot(engine, "full", 2)), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("refresh: true reruns every opaque check, and no memoized one", () =>
		Effect.gen(function* () {
			const aged = opaqueAt("aged", "footnote-undefined", { maxAge: Duration.hours(6) });
			const policy = opaqueAt("policy", "footnote-source-unknown", { reads: {}, check: () => Check.reuse("offline") });
			const memoized = probe({
				id: "memoized",
				code: "actor-email",
				scope: "bundle",
				reads: { targets: Facts.LinkTargets },
			});
			const engine = yield* started({ checks: [aged.check, policy.check, memoized.check] });
			const calm = yield* validateRoot(engine, "full", 1);
			assert.deepStrictEqual(ran(calm), []);
			const forced = yield* validateRoot(engine, "full", 1, [], true);
			assert.deepStrictEqual(ran(forced), ["aged:", "policy:"]);
			assert.deepStrictEqual(
				forced.checkRuns.map(({ refresh, reason }) => [refresh, reason]),
				[
					[true, "refresh requested"],
					[true, "refresh requested"],
				],
			);
			assert.deepStrictEqual(memoized.runs, [""]);
			// The request is for one event: the next one reuses again.
			assert.deepStrictEqual(ran(yield* validateRoot(engine, "full", 2)), []);
			// And an edit-tier event is not a full one: a keystroke runs no opaque check even when asked to refresh.
			assert.deepStrictEqual(ran(yield* validateRoot(engine, "edit", 3, [], true)), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an opaque check without refresh runs on every full event", () =>
		Effect.gen(function* () {
			const opaque = probe({ id: "bare", code: "footnote-undefined", scope: "bundle", reads: {}, kind: "opaque" });
			const engine = yield* started({ checks: [opaque.check] });
			const first = yield* validateRoot(engine, "full", 0);
			const second = yield* validateRoot(engine, "full", 0);
			assert.deepStrictEqual([ran(first), ran(second)], [["bare:"], ["bare:"]]);
			assert.deepStrictEqual(opaque.runs, ["", "", ""]);
			assert.isFalse(first.checkRuns[0]?.refresh);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("the Check.run span", () => {
	it.effect("each run opens one, under the dispatch, with the check's id and scope and whether it was a refresh", () =>
		Effect.gen(function* () {
			const perDocument = probe({
				id: "per-document",
				code: "footnote-undefined",
				scope: "document",
				reads: { document: Facts.Document },
			});
			const opaque = opaqueAt("opaque", "footnote-source-unknown", { maxAge: Duration.hours(6) });
			const engine = yield* makeGivenEngine(
				{ disabledChecks: NO_GIT_CHECKS },
				{ checks: [perDocument.check, opaque.check] },
			);
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			const first = yield* SpanCapture.run(engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" })));
			const runs = first.spans.filter((span) => span.name === "Check.run");
			// Two documents and the bundle: three runs, three spans.
			assert.strictEqual(runs.length, 3);
			for (const span of runs) {
				assert.deepStrictEqual(span.parent, Option.some("Engine.dispatch"));
				// Attributes are ids and roles: no path of the root or of a document.
				for (const [key, value] of span.attributes) {
					assert.match(key, /^okfit(\.[a-z][a-z0-9_]*)+$/, key);
					assert.isFalse(String(value).includes(ROOT), key);
					assert.isFalse(String(value).includes(".md"), key);
				}
				assert.isFalse(span.attributes.get("okfit.check.refresh"));
			}
			assert.deepStrictEqual(runs.map((span) => span.attributes.get("okfit.check.id")).toSorted(), [
				"opaque",
				"per-document",
				"per-document",
			]);
			assert.deepStrictEqual(runs.map((span) => span.attributes.get("okfit.check.scope")).toSorted(), [
				"bundle",
				"document",
				"document",
			]);
			// An event that owes nothing opens none, and a refresh request opens one for the opaque check, marked.
			const calm = yield* SpanCapture.run(validateRoot(engine, "full", 1));
			assert.strictEqual(calm.spans.filter((span) => span.name === "Check.run").length, 0);
			const forced = yield* SpanCapture.run(validateRoot(engine, "full", 1, [], true));
			const only = forced.spans.filter((span) => span.name === "Check.run");
			assert.strictEqual(only.length, 1);
			assert.strictEqual(only[0]?.attributes.get("okfit.check.id"), "opaque");
			assert.isTrue(only[0]?.attributes.get("okfit.check.refresh"));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
