import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { Effect, Option } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { applyFixes } from "../../src/fixes/apply.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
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
import { entryOf } from "../utils/entry.js";
import { exact } from "../utils/fixes.js";

// The registered `hard-wrapped-paragraph` check through the engine: where it runs, and what its fix leaves on disk.

const CODE = "hard-wrapped-paragraph";
const ON = { lint: { hard_wrapped_paragraph: "warn" } } as const satisfies Partial<OkfitConfig>;
const WRAPPED = "One paragraph\nover two lines.";
const SEED = {
	[`${ROOT}/a.md`]: moduleConcept("A", WRAPPED),
	[`${ROOT}/gen/b.md`]: moduleConcept("B", WRAPPED),
	[`${ROOT}/index.md`]: `# Index\n\n${WRAPPED}\n`,
	[`${ROOT}/plain.md`]: `# Plain\n\n<!-- okfit-disable-next-line ${CODE} -- a sample -->\n${WRAPPED}\n`,
};
const FILES = ["a.md", "gen/b.md", "index.md", "plain.md"];

const validated = (tables: Partial<OkfitConfig>) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		const config = { ...sessionConfig(), ...tables };
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config, projectRoot: "/repo" }))]);
		const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return {
			engine,
			ran: outcome.checkRuns.filter(({ id }) => id === CODE).map(({ file }) => file),
			found: [...validatedOf(outcome.bundles.get(ROOT)).current.values()]
				.flat()
				.filter(({ code }) => code === CODE || code.startsWith("suppression"))
				.map(({ file, code, severity }) => `${file} ${code} ${severity}`)
				.toSorted(),
		};
	});

describe(`${CODE}, through the engine`, () => {
	it.effect("does not run until a config turns it on", () =>
		Effect.gen(function* () {
			const { ran, found } = yield* validated({});
			assert.deepStrictEqual([ran, found], [[], []]);
			const statusOf = (tables: Partial<OkfitConfig>) =>
				describeChecks({ config: { ...sessionConfig(), ...tables }, profile: Option.none() }).find(
					({ id }) => id === CODE,
				)?.status;
			assert.deepStrictEqual([statusOf({}), statusOf(ON)], ["disabled-by-config", "implemented"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("judges every Markdown file of the bundle, concept or not, and keeps to a comment", () =>
		Effect.gen(function* () {
			const { ran, found } = yield* validated(ON);
			assert.deepStrictEqual(ran.toSorted(), FILES);
			assert.deepStrictEqual(
				found,
				FILES.slice(0, 3).map((file) => `${file} ${CODE} warning`),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("follows an override by path and by kind of file", () =>
		Effect.gen(function* () {
			const byPath = yield* validated({ overrides: { gen: { files: ["okf/gen/**"], ...ON } } });
			assert.deepStrictEqual(byPath.found, [`gen/b.md ${CODE} warning`]);
			const byKind = yield* validated({ overrides: { index: { kinds: ["index"], ...ON } } });
			assert.deepStrictEqual(byKind.found, [`index.md ${CODE} warning`]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("the fix joins the lines on disk, and leaves a suppressed paragraph alone", () =>
		Effect.gen(function* () {
			const { engine } = yield* validated(ON);
			const entry = entryOf(ROOT, "read-write");
			const done = yield* applyFixes({ engine, entry, now: NOW, tier: "full", dryRun: false });
			assert.deepStrictEqual(
				done.edits.map(({ path, codes }) => [path, codes]),
				FILES.slice(0, 3).map((file) => [file, [CODE]]),
			);
			assert.strictEqual(yield* exact("a.md"), moduleConcept("A", "One paragraph over two lines."));
			assert.strictEqual(yield* exact("plain.md"), SEED[`${ROOT}/plain.md`]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
