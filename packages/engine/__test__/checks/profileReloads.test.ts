import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	bundleDropped,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
} from "../utils/engine.js";
import { softwareProject, withChecks } from "../utils/profiles.js";

// A profile whose module is edited gives the runner a new list of checks each time. What the runner keeps for the codes of a
// list that has gone is not kept: a server that lives for days holds what its current profile needs.

const RELOADS = 120;

/** A profile whose one check reports under a code of its own to reload number `n`. */
const versionOf = (n: number) =>
	probe({ id: `reload/check-${n}`, code: `reload/code-${n}`, source: "profile", scope: "bundle", reads: {} }).check;

describe("the check runner over a profile that is reloaded", () => {
	it.effect("holds the severity facts of the profile it runs now, not of every version it has run", () =>
		Effect.gen(function* () {
			const base = yield* softwareProject;
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			const regive = (n: number) =>
				Effect.gen(function* () {
					yield* committing(engine, [
						givenBundle(
							inputsAt(ROOT, {
								config: sessionConfig({ reload: { [`code_${n}`]: "warn" } }),
								profile: Option.some(withChecks(base, [versionOf(n)])),
							}),
						),
					]);
					yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				});
			yield* regive(0);
			const first = (yield* engine.runnerStats()).held.severities;
			assert.isAbove(first, 0, "control: the runner holds severity facts at all");
			for (let n = 1; n <= RELOADS; n++) yield* regive(n);
			const last = (yield* engine.runnerStats()).held.severities;
			assert.strictEqual(last, first);
			// Releasing the root takes the rest with it.
			yield* engine.dispatch(eventOf([bundleDropped()], { tier: "full" }));
			assert.strictEqual((yield* engine.runnerStats()).held.severities, 0);
		}).pipe(Effect.provide(enginePlatform({ [`${ROOT}/a.md`]: moduleConcept("A", "Some prose.") }))),
	);
});
