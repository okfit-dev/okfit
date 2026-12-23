import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import type { AnyCheck, OkfitConfig } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Effect } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { make as makePinned } from "../../src/engine/Engine.js";
import type { EngineChange } from "../../src/engine/events.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	closed,
	committing,
	edited,
	enginePlatform,
	eventOf,
	inputsAt,
	opened,
	pinned,
} from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";

// What a document run depends on is the level each of the check's codes has at that document, and nothing else of `[lint]`
// and `[overrides]`: which documents an edit of either reruns, on both tiers, and what goes with a document and a root.

const FILES = ["a.md", "b.md", "gen/c.md", "gen/d.md", "web/e.md"];
const SEED = Object.fromEntries(FILES.map((file) => [`${ROOT}/${file}`, moduleConcept(file)]));
const GEN = ["gen/c.md", "gen/d.md"];
const TIERS = ["edit", "full"] as const;
type Tier = (typeof TIERS)[number];

const configOf = (overrides: OkfitConfig["overrides"], lint: OkfitConfig["lint"] = {}): OkfitConfig => ({
	...sessionConfig(lint),
	...(overrides === undefined ? {} : { overrides }),
});

const repinned = (overrides: OkfitConfig["overrides"], lint: OkfitConfig["lint"] = {}) =>
	pinned(inputsAt(ROOT, { config: configOf(overrides, lint) }));

/** An engine over `checks` with the root pinned and validated once, on the `full` tier. */
const started = (checks: ReadonlyArray<AnyCheck>, overrides: OkfitConfig["overrides"], lint?: OkfitConfig["lint"]) =>
	Effect.gen(function* () {
		const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS }, { checks });
		yield* committing(engine, [repinned(overrides, lint)]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

/** The documents one event ran the check for. */
const ranFor = (engine: EngineShape, changes: ReadonlyArray<EngineChange>, tier: Tier) =>
	Effect.map(engine.dispatch(eventOf(changes, { validate: [ROOT], tier })), (outcome) =>
		outcome.checkRuns.map((run) => run.file ?? ""),
	);

const found = (engine: EngineShape) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (files) =>
		[...files.values()]
			.flat()
			.map((entry) => `${entry.file} ${entry.code} ${entry.severity}`)
			.sort(),
	);

/** A document check of two codes that reads no fact, so only a level can make its result stale. */
const levelsOnly = () =>
	probe({
		id: "p",
		code: "broken-links",
		alsoCodes: ["actor-email"],
		scope: "document",
		reads: {},
		give: ({ file }) => [finding(file ?? "", "broken-links", "x")],
	});

const WARN = Object.fromEntries(FILES.map((file) => [file, "warning"]));
const reported = (levels: Readonly<Record<string, string>>) =>
	Object.entries({ ...WARN, ...levels })
		.filter(([, level]) => level !== "off")
		.map(([file, level]) => `${file} broken-links ${level}`)
		.sort();

describe("a document run depends on the levels at its document", () => {
	for (const tier of TIERS) {
		const gen = { files: ["okf/gen/**"], lint: { broken_links: "error" } } as const;

		it.effect(`an override that comes, changes, moves and goes reruns the documents it reaches (${tier})`, () =>
			Effect.gen(function* () {
				const engine = yield* started([levelsOnly().check], undefined);
				assert.deepStrictEqual(yield* found(engine), reported({}));
				assert.deepStrictEqual(yield* ranFor(engine, [repinned({ gen })], tier), GEN);
				assert.deepStrictEqual(yield* found(engine), reported({ "gen/c.md": "error", "gen/d.md": "error" }));
				const off = { ...gen, lint: { broken_links: "off", actor_email: "off" } } as const;
				assert.deepStrictEqual(yield* ranFor(engine, [repinned({ gen: off })], tier), GEN);
				assert.deepStrictEqual(yield* found(engine), reported({ "gen/c.md": "off", "gen/d.md": "off" }));
				const moved = { ...gen, files: ["okf/web/**", "okf/gen/c.md"] };
				assert.deepStrictEqual(yield* ranFor(engine, [repinned({ gen: moved })], tier), [...GEN, "web/e.md"]);
				assert.deepStrictEqual(yield* found(engine), reported({ "gen/c.md": "error", "web/e.md": "error" }));
				assert.deepStrictEqual(yield* ranFor(engine, [repinned(undefined)], tier), ["gen/c.md", "web/e.md"]);
				assert.deepStrictEqual(yield* found(engine), reported({}));
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(`the second code of a check counts, and its run is told what is off (${tier})`, () =>
			Effect.gen(function* () {
				const both = levelsOnly();
				const engine = yield* started([both.check], undefined);
				const change = repinned({ gen: { files: ["okf/gen/c.md"], lint: { actor_email: "off" } } });
				assert.deepStrictEqual(yield* ranFor(engine, [change], tier), ["gen/c.md"]);
				assert.deepStrictEqual(both.offs.at(-1), ["actor-email"]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(`an edit that changes no document's levels reruns nothing (${tier})`, () =>
			Effect.gen(function* () {
				const engine = yield* started([levelsOnly().check], { gen });
				const same: ReadonlyArray<readonly [string, OkfitConfig["overrides"], OkfitConfig["lint"]?]> = [
					["another id and another glob for the same files", { x: { ...gen, files: ["okf/gen/?.md"] } }],
					["an override of no document", { gen, z: { files: ["okf/none/**"], lint: { broken_links: "off" } } }],
					["an override of a file kind no document has", { gen, z: { kinds: ["log"], lint: { broken_links: "off" } } }],
					["an override that sets the base level", { gen, a: { files: ["**"], lint: { broken_links: "warn" } } }],
					["a code that is not the check's", { gen, z: { files: ["**"], lint: { stale: "off" } } }],
				];
				for (const [what, overrides, lint] of same)
					assert.deepStrictEqual(yield* ranFor(engine, [repinned(overrides, lint)], tier), [], what);
				// Control: a base level that does move reruns the documents that take it, and not the overridden ones.
				assert.deepStrictEqual(yield* ranFor(engine, [repinned({ gen }, { broken_links: "info" })], tier), [
					"a.md",
					"b.md",
					"web/e.md",
				]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(`a document that stops being a concept reruns itself only, and again when it is one (${tier})`, () =>
			Effect.gen(function* () {
				const engine = yield* started([levelsOnly().check], {
					c: { kinds: ["concept"], lint: { broken_links: "info" } },
				});
				const info = Object.fromEntries(FILES.map((file) => [file, "info"]));
				assert.deepStrictEqual(yield* found(engine), reported(info));
				assert.deepStrictEqual(yield* ranFor(engine, [edited(`${ROOT}/a.md`, "# Plain\n")], tier), ["a.md"]);
				assert.deepStrictEqual(yield* found(engine), reported({ ...info, "a.md": "warning" }));
				// Its prose moves and its kind does not.
				assert.deepStrictEqual(yield* ranFor(engine, [edited(`${ROOT}/a.md`, "# Still plain\n")], tier), []);
				assert.deepStrictEqual(yield* ranFor(engine, [edited(`${ROOT}/a.md`, moduleConcept("A"))], tier), ["a.md"]);
				assert.deepStrictEqual(yield* found(engine), reported(info));
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(`a kinds override that comes after the first run is followed by kind (${tier})`, () =>
			Effect.gen(function* () {
				const engine = yield* started([levelsOnly().check], undefined);
				yield* ranFor(engine, [edited(`${ROOT}/b.md`, "# Plain\n")], tier);
				const plain = { p: { kinds: ["bundle-file"], lint: { broken_links: "error" } } } as const;
				assert.deepStrictEqual(yield* ranFor(engine, [repinned(plain)], tier), ["b.md"]);
				assert.deepStrictEqual(yield* ranFor(engine, [edited(`${ROOT}/a.md`, "# Plain\n")], tier), ["a.md"]);
				assert.deepStrictEqual(yield* found(engine), reported({ "a.md": "error", "b.md": "error" }));
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);

		it.effect(`a finding about another file follows the level there, one about no file the base (${tier})`, () =>
			Effect.gen(function* () {
				const elsewhere = probe({
					id: "p",
					code: "broken-links",
					scope: "document",
					reads: {},
					give: ({ file }) =>
						file === "a.md"
							? [finding("web/e.md", "broken-links", "there")]
							: file === "b.md"
								? [finding("", "broken-links", "nowhere")]
								: [],
				});
				const engine = yield* started([elsewhere.check], undefined);
				assert.deepStrictEqual(yield* found(engine), [" broken-links warning", "web/e.md broken-links warning"]);
				const web = (level: "off" | "error") => ({ w: { files: ["okf/web/**"], lint: { broken_links: level } } });
				// The run that named the file is owed, beside the file's own; a dropped finding is followed as a reported one is.
				for (const [level, left] of [
					["off", []],
					["error", ["web/e.md broken-links error"]],
				] as const) {
					assert.deepStrictEqual(yield* ranFor(engine, [repinned(web(level))], tier), ["a.md", "web/e.md"], level);
					assert.deepStrictEqual(yield* found(engine), [" broken-links warning", ...left], level);
				}
				// Every document is overridden and the base moves: only the run whose finding is about no file is owed.
				const all = { w: { files: ["**"], lint: { broken_links: "error" } } } as const;
				yield* ranFor(engine, [repinned(all)], tier);
				assert.deepStrictEqual(yield* ranFor(engine, [repinned(all, { broken_links: "info" })], tier), ["b.md"]);
				assert.deepStrictEqual(yield* found(engine), [" broken-links info", "web/e.md broken-links error"]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	}
});

describe("a level is released with what it was made for", () => {
	const kinds = { c: { kinds: ["concept"], lint: { broken_links: "info" } } } as const;
	const held = (engine: EngineShape) => Effect.map(engine.runnerStats(), (stats) => stats.held);

	it.effect("a document that comes and goes leaves none", () =>
		Effect.gen(function* () {
			const engine = yield* started([levelsOnly().check], kinds);
			const before = yield* held(engine);
			assert.strictEqual(before.fileFacts, FILES.length);
			yield* ranFor(engine, [opened(`${ROOT}/new.md`, moduleConcept("New"))], "edit");
			// Control: while it is there it holds one.
			assert.strictEqual((yield* held(engine)).fileFacts, FILES.length + 1);
			yield* ranFor(engine, [closed(`${ROOT}/new.md`)], "edit");
			assert.deepStrictEqual(yield* held(engine), before);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a file a check's findings no longer name leaves none", () =>
		Effect.gen(function* () {
			let names = 0;
			const elsewhere = probe({
				id: "p",
				code: "broken-links",
				scope: "document",
				reads: { document: Facts.Document },
				give: ({ file }) => (file === "a.md" ? [finding(`gone-${names++}.md`, "broken-links", "there")] : []),
			});
			const engine = yield* started([elsewhere.check], undefined);
			const before = yield* held(engine);
			assert.strictEqual(before.fileFacts, FILES.length + 1);
			for (const body of ["One.", "Two.", "Three."])
				assert.deepStrictEqual(yield* ranFor(engine, [edited(`${ROOT}/a.md`, moduleConcept("A", body))], "edit"), [
					"a.md",
				]);
			assert.strictEqual(names, 4);
			assert.deepStrictEqual(yield* held(engine), before);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a root that is unpinned leaves none, whatever its levels read, and starts again when it is pinned", () =>
		Effect.gen(function* () {
			const engine = yield* started([levelsOnly().check], kinds);
			yield* committing(engine, [{ _tag: "BundleUnpinned", root: ROOT }]);
			assert.strictEqual((yield* held(engine)).fileFacts, 0);
			// Nor does one keep what it read alive: only the root's own sources and the engine's are left.
			yield* Effect.promise(macrotask);
			assert.deepStrictEqual(snapshotNodes(yield* engine.snapshot()).map(FactGraph.label), [
				"diskRevision",
				"documents",
				`inputs:${ROOT}`,
				"now",
				`result:${ROOT}`,
			]);
			yield* committing(engine, [repinned(kinds)]);
			assert.deepStrictEqual(yield* ranFor(engine, [], "full"), FILES);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
