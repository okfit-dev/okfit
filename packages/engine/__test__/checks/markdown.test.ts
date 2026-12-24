import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";

import { Effect, Option } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange } from "../../src/engine/events.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	committing,
	edited,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	opened,
	validatedOf,
} from "../utils/engine.js";

// The registered `markdown` check through the engine: which files an event reruns it for, and what it reports there.

type Tables = Pick<OkfitConfig, "markdown" | "overrides" | "lint">;

const FILES = ["a.md", "gen/b.md", "index.md", "plain.md"];
const URL = "\nSee https://example.com for more.\n";
const SEED = {
	[`${ROOT}/a.md`]: `${moduleConcept("A")}${URL}`,
	[`${ROOT}/gen/b.md`]: `${moduleConcept("B")}${URL}`,
	[`${ROOT}/index.md`]: `# Index\n${URL}`,
	[`${ROOT}/plain.md`]: `# Plain\n${URL}`,
};
const TIERS = ["edit", "full"] as const;
const ON = { markdown: { no_bare_urls: "warn", line_length: "warn" } } as const;

const regiven = (tables: Tables) =>
	givenBundle(inputsAt(ROOT, { config: { ...sessionConfig(), ...tables }, projectRoot: "/repo" }));

const started = (tables: Tables) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [regiven(tables)]);
		/** The files the check ran for, and what it reports now, as `file code severity`. */
		const after = (changes: ReadonlyArray<EngineChange>, tier: "edit" | "full" = "full") =>
			Effect.map(engine.dispatch(eventOf(changes, { validate: [ROOT], tier })), (outcome) => ({
				ran: outcome.checkRuns.filter(({ id }) => id === "markdown").map(({ file }) => file ?? ""),
				found: [...validatedOf(outcome.bundles.get(ROOT)).current.values()]
					.flat()
					.filter(({ source }) => source === "markdown")
					.map(({ file, code, severity }) => `${file} ${code} ${severity}`),
			}));
		return { after, first: yield* after([]) };
	});

const urls = (files: ReadonlyArray<string>, severity = "warning") =>
	files.map((file) => `${file} markdown/no-bare-urls ${severity}`);

describe("the markdown check, through the engine", () => {
	it.effect("lints every Markdown file of the bundle, concept or not, once a code is on", () =>
		Effect.gen(function* () {
			const { first } = yield* started({ lint: ON });
			assert.deepStrictEqual(first.ran.toSorted(), FILES);
			assert.deepStrictEqual(first.found.toSorted(), urls(FILES));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("does not run while every code is off, and is then disabled by config", () =>
		Effect.gen(function* () {
			const statusOf = (tables: Tables) =>
				describeChecks({ config: { ...sessionConfig(), ...tables }, profile: Option.none() }).find(
					({ id }) => id === "markdown",
				);
			const off = { lint: { markdown: { default: "off" } } } satisfies Tables;
			assert.deepStrictEqual((yield* started(off)).first, { ran: [], found: [] });
			assert.strictEqual(statusOf(off)?.status, "disabled-by-config");
			assert.strictEqual(statusOf({ lint: ON })?.status, "implemented");
			const overridden = { ...off, overrides: { gen: { files: ["okf/gen/**"], lint: ON } } };
			assert.strictEqual(statusOf(overridden)?.status, "implemented");
			assert.deepStrictEqual((yield* started(overridden)).first.found, urls(["gen/b.md"]));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("with nothing set, reports okfit's own rule alone, in every Markdown file", () => {
		const hidden = `${SEED[`${ROOT}/plain.md`]}\nhttps://a.example with\u200B one.\n`;
		return Effect.gen(function* () {
			const { first } = yield* started({});
			assert.deepStrictEqual(first.found, ["plain.md markdown/no-invisible-characters warning"]);
		}).pipe(Effect.provide(enginePlatform({ ...SEED, [`${ROOT}/plain.md`]: hidden })));
	});

	for (const tier of TIERS) {
		it.effect(`an edit of one document reruns it for that one only (${tier})`, () =>
			Effect.gen(function* () {
				const { after } = yield* started({ lint: ON });
				const path = `${ROOT}/a.md`;
				yield* after([opened(path, SEED[path] ?? "")], tier);
				const edit = yield* after([edited(path, `${moduleConcept("A")}\nClean now.\n`)], tier);
				assert.deepStrictEqual(edit.ran, ["a.md"]);
				assert.deepStrictEqual(edit.found.toSorted(), urls(["gen/b.md", "index.md", "plain.md"]));
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(`a config edit reruns it for the files whose rules it changes, and for none otherwise (${tier})`, () =>
			Effect.gen(function* () {
				const { after } = yield* started({ lint: ON });
				const gen = { files: ["okf/gen/**"] };
				const steps: ReadonlyArray<readonly [string, Tables, ReadonlyArray<string>]> = [
					["a level of another code", { lint: { ...ON, stale: "off" } }, []],
					["an override that sets the level there is", { lint: ON, overrides: { gen: { ...gen, lint: ON } } }, []],
					["an override of no file", { lint: ON, overrides: { x: { files: ["okf/x/**"], markdown: short } } }, []],
					["the settings of a folder", { lint: ON, overrides: { gen: { ...gen, markdown: short } } }, ["gen/b.md"]],
					[
						"the level of a folder",
						{
							lint: ON,
							overrides: { gen: { ...gen, markdown: short, lint: { markdown: { line_length: "off" } } } },
						},
						["gen/b.md"],
					],
					["the base again", { lint: ON }, ["gen/b.md"]],
				];
				for (const [what, tables, expected] of steps)
					assert.deepStrictEqual((yield* after([regiven(tables)], tier)).ran, expected, what);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	}

	it.effect("reports each code at the level of its file", () =>
		Effect.gen(function* () {
			const { first } = yield* started({
				lint: ON,
				overrides: {
					gen: { files: ["okf/gen/**"], lint: { markdown: { no_bare_urls: "error" } } },
					indexes: { kinds: ["index"], lint: { markdown: { no_bare_urls: "off" } } },
				},
			});
			assert.deepStrictEqual(first.found.toSorted(), [
				...urls(["a.md"]),
				...urls(["gen/b.md"], "error"),
				...urls(["plain.md"]),
			]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

const short = { rules: { "line-length": { line_length: 10 } } } as const;
