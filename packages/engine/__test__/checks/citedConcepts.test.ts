import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { Effect, Option } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	validatedOf,
} from "../utils/engine.js";

// The registered `cited-concept-missing` check through the engine: when it runs, and what its level follows.

const CODE = "cited-concept-missing";
const ON = { lint: { cited_concept_missing: "info" } } as const satisfies Partial<OkfitConfig>;
const CITES = "See `modules/gone`.";
const SEED = {
	[`${ROOT}/modules/a.md`]: moduleConcept("A", CITES),
	[`${ROOT}/modules/b.md`]: moduleConcept("B", `<!-- okfit-disable-next-line ${CODE} -- a sample -->\n${CITES}`),
	[`${ROOT}/log.md`]: `# Log\n\n${CITES}\n`,
	[`${ROOT}/README.md`]: `# Readme\n\n${CITES}\n`,
};

const validated = (tables: Partial<OkfitConfig>) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		const config = { ...sessionConfig(), ...tables };
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config, projectRoot: "/repo" }))]);
		const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return {
			ran: outcome.checkRuns.some(({ id }) => id === CODE),
			found: [...validatedOf(outcome.bundles.get(ROOT)).current.values()]
				.flat()
				.filter(({ code }) => code === CODE || code.startsWith("suppression"))
				.map(({ file, code, severity }) => `${file} ${code} ${severity}`),
		};
	});

describe(`${CODE}, through the engine`, () => {
	it.effect("does not run until a config turns it on", () =>
		Effect.gen(function* () {
			const { ran, found } = yield* validated({});
			assert.deepStrictEqual([ran, found], [false, []]);
			const statusOf = (tables: Partial<OkfitConfig>) =>
				describeChecks({ config: { ...sessionConfig(), ...tables }, profile: Option.none() }).find(
					({ id }) => id === CODE,
				)?.status;
			assert.deepStrictEqual([statusOf({}), statusOf(ON)], ["disabled-by-config", "implemented"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("judges concepts only, at the config's level, and keeps to a comment", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual((yield* validated(ON)).found, [`modules/a.md ${CODE} info`]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("follows an override by path", () =>
		Effect.gen(function* () {
			const on = {
				overrides: { a: { files: ["okf/modules/a.md"], lint: { cited_concept_missing: "error" } } },
			} as const;
			assert.deepStrictEqual((yield* validated(on)).found, [`modules/a.md ${CODE} error`]);
			const off = {
				...ON,
				overrides: { a: { files: ["okf/modules/a.md"], lint: { cited_concept_missing: "off" } } },
			} as const;
			assert.deepStrictEqual((yield* validated(off)).found, []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
