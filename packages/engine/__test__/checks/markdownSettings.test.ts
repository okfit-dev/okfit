import { assert, describe, it } from "@effect/vitest";
import type { MarkdownSettings, OkfitConfig } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Effect } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange } from "../../src/engine/events.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	bundleDropped,
	closed,
	committing,
	edited,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	opened,
} from "../utils/engine.js";

// `Facts.MarkdownSettings` through the engine: what a check reads for each file, and which files an edit of the settings
// reruns it for. A probe reads it alone; the check that does is in `markdown.test.ts`.

type Tables = Pick<OkfitConfig, "markdown" | "overrides" | "lint">;

const FILES = ["a.md", "b.md", "gen/c.md", "gen/d.md"];
const SEED = Object.fromEntries(FILES.map((file) => [`${ROOT}/${file}`, moduleConcept(file)]));
const TIERS = ["edit", "full"] as const;

const regiven = (tables: Tables, projectRoot = "/repo") =>
	givenBundle(inputsAt(ROOT, { config: { ...sessionConfig(), ...tables }, projectRoot }));

/** A reader of the settings alone, and what it last read for each file. */
const reader = () => {
	const seen = new Map<string, Readonly<Record<string, unknown>>>();
	const { check } = probe({
		id: "reads-settings",
		code: "broken-links",
		scope: "document",
		reads: { settings: Facts.MarkdownSettings },
		give: ({ file, values }) => {
			seen.set(file ?? "", Object.fromEntries(values.settings as MarkdownSettings));
			return [];
		},
	});
	return { check, seen };
};

const started = (check: ReturnType<typeof reader>["check"], tables: Tables, projectRoot?: string) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [check] });
		yield* committing(engine, [regiven(tables, projectRoot)]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

const ranFor = (engine: EngineShape, change: EngineChange, tier: "edit" | "full") =>
	Effect.map(engine.dispatch(eventOf([change], { validate: [ROOT], tier })), (outcome) =>
		outcome.checkRuns.map((run) => run.file ?? ""),
	);

const line = (length: number) => ({ rules: { "line-length": { line_length: length } } });

describe("Facts.MarkdownSettings, through the engine", () => {
	it.effect(
		"gives each file its own settings: the base, one override, two in id order, an array replaced, a kind",
		() =>
			Effect.gen(function* () {
				const { check, seen } = reader();
				const markdown = { rules: { "line-length": { line_length: 80, code: true }, names: { names: ["a", "b"] } } };
				yield* started(check, {
					markdown,
					overrides: {
						z: { files: ["okf/gen/d.md"], markdown: { rules: { names: { names: ["d"] }, ...line(300).rules } } },
						gen: { files: ["okf/gen/**"], markdown: line(200) },
						plain: { kinds: ["bundle-file"], markdown: line(0) },
					},
				});
				assert.deepStrictEqual(Object.fromEntries(seen), {
					"a.md": markdown.rules,
					"b.md": { ...markdown.rules, "line-length": { line_length: 0, code: true } },
					"gen/c.md": { ...markdown.rules, "line-length": { line_length: 200, code: true } },
					"gen/d.md": { "line-length": { line_length: 300, code: true }, names: { names: ["d"] } },
				});
			}).pipe(Effect.provide(enginePlatform({ ...SEED, [`${ROOT}/b.md`]: "# Plain\n" }))),
	);

	it.effect("matches globs from the project root, which for a mounted bundle is the bundle", () =>
		Effect.gen(function* () {
			const { check, seen } = reader();
			yield* started(check, { overrides: { gen: { files: ["gen/**"], markdown: line(200) } } }, ROOT);
			assert.deepStrictEqual(seen.get("gen/c.md"), line(200).rules);
			assert.deepStrictEqual(seen.get("a.md"), {});
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	for (const tier of TIERS) {
		it.effect(`an edit reruns a reader for the files whose settings it changes, and for none otherwise (${tier})`, () =>
			Effect.gen(function* () {
				const { check, seen } = reader();
				const gen = { files: ["okf/gen/**"], markdown: line(200) } as const;
				const engine = yield* started(check, { markdown: line(80) });
				const GEN = ["gen/c.md", "gen/d.md"];
				const steps: ReadonlyArray<readonly [string, Tables, ReadonlyArray<string>]> = [
					["an override that comes", { markdown: line(80), overrides: { gen } }, GEN],
					[
						"the same tables, built again",
						{ markdown: line(80), overrides: { gen: { ...gen, markdown: line(200) } } },
						[],
					],
					["the base of a setting the override sets", { markdown: line(90), overrides: { gen } }, ["a.md", "b.md"]],
					[
						"an override that sets what is there, and one of no file",
						{
							markdown: line(90),
							overrides: {
								gen,
								h: { files: ["okf/gen/c.md"], markdown: line(200) },
								none: { files: ["okf/x/**"], markdown: line(1) },
							},
						},
						[],
					],
					[
						"one file more",
						{ markdown: line(90), overrides: { gen, h: { files: ["okf/a.md"], markdown: line(1) } } },
						["a.md"],
					],
					// A level of another code, and a rule's level: neither is a setting.
					[
						"a level",
						{
							markdown: line(90),
							overrides: { gen, h: { files: ["okf/a.md"], markdown: line(1), lint: { stale: "off" } } },
						},
						[],
					],
					["every override gone", { markdown: line(90) }, ["a.md", ...GEN]],
				];
				for (const [what, tables, expected] of steps)
					assert.deepStrictEqual(yield* ranFor(engine, regiven(tables), tier), expected, what);
				assert.deepStrictEqual(
					Object.fromEntries(seen),
					Object.fromEntries(FILES.map((file) => [file, line(90).rules])),
				);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(`a file that stops being a concept reruns itself only under a kinds override (${tier})`, () =>
			Effect.gen(function* () {
				const { check, seen } = reader();
				const engine = yield* started(check, { overrides: { c: { kinds: ["concept"], markdown: line(200) } } });
				assert.deepStrictEqual(yield* ranFor(engine, edited(`${ROOT}/a.md`, "# Plain\n"), tier), ["a.md"]);
				assert.deepStrictEqual(seen.get("a.md"), {});
				assert.deepStrictEqual(yield* ranFor(engine, edited(`${ROOT}/a.md`, "# Still plain\n"), tier), []);
				assert.deepStrictEqual(yield* ranFor(engine, edited(`${ROOT}/a.md`, moduleConcept("A")), tier), ["a.md"]);
				assert.deepStrictEqual(seen.get("a.md"), line(200).rules);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	}

	it.effect("is released with its file and with its root", () =>
		Effect.gen(function* () {
			const engine = yield* started(reader().check, { overrides: { c: { kinds: ["concept"], markdown: line(200) } } });
			const held = Effect.map(engine.runnerStats(), (stats) => stats.held.fileFacts);
			// The levels of the check's code and the settings, for each file.
			assert.strictEqual(yield* held, 2 * FILES.length);
			yield* ranFor(engine, opened(`${ROOT}/new.md`, moduleConcept("New")), "edit");
			assert.strictEqual(yield* held, 2 * FILES.length + 2);
			yield* ranFor(engine, closed(`${ROOT}/new.md`), "edit");
			assert.strictEqual(yield* held, 2 * FILES.length);
			yield* committing(engine, [bundleDropped()]);
			assert.strictEqual(yield* held, 0);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
