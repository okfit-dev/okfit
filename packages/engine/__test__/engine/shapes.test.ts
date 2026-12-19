import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig, ResolvedShape } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Effect, FileSystem } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { make as makePinned } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, inputsAt, opened, pinned } from "../utils/engine.js";
import { macrotask, snapshotLabel, snapshotNodes } from "../utils/factGraph.js";

// The resolved shapes as facts: `Facts.Shapes` (one projection for the bundle, a type's shape resolved) and
// `Facts.DocumentShape` (the shape of one document's type, so a shape edit reruns only the readers of that type's
// documents). `TypeRules` no longer carries the shape, so a shape edit moves no reader of the type rules.

const [A, B, C, D] = ["a.md", "b.md", "c.md", "d.md"].map((file) => `${ROOT}/${file}`) as [
	string,
	string,
	string,
	string,
];

const of = (type: string, title: string): string => `---\ntype: ${type}\ntitle: ${title}\n---\n\n# ${title}\n\nBody.\n`;

/** Two documents of `Module`, one of `Note` and one of `Plain`, which declares no shape. */
const SEED = {
	[A]: of("Module", "A"),
	[B]: of("Note", "B"),
	[C]: of("Module", "C"),
	[D]: of("Plain", "D"),
};

const MODULE_SHAPE = {
	order: ["purpose", "limits"],
	sections: { purpose: { heading: "Purpose" }, limits: { heading: "Limits" } },
} as const;
const NOTE_SHAPE = { sections: { summary: { heading: "Summary" } } } as const;

type Types = NonNullable<OkfitConfig["types"]>;

/** The config of the tests: three types, two of them with a shape. */
const configOf = (types: Types, over: Partial<OkfitConfig> = {}): OkfitConfig => ({
	...sessionConfig(),
	types,
	...over,
});

const TYPES = (): Types => ({
	Module: { shape: MODULE_SHAPE },
	Note: { shape: NOTE_SHAPE },
	Plain: {},
});

/** The runs of `outcome` as exact `id\0file` lists. */
const runs = (outcome: EventOutcome): ReadonlyArray<string> =>
	outcome.checkRuns.map(({ id, file }) => `${id}\0${file ?? ""}`).sort();

const expected = (id: string, files: ReadonlyArray<string>): ReadonlyArray<string> =>
	files.map((file) => `${id}\0${file}`).sort();

const ALL = ["a.md", "b.md", "c.md", "d.md"];

/** Three readers, one per fact, and the engine they run in, validated once on the `full` tier. */
const started = Effect.gen(function* () {
	const seen: Array<Readonly<Record<string, ResolvedShape>>> = [];
	const rules = probe({
		id: "reads-rules",
		code: "footnote-undefined",
		scope: "document",
		reads: { rules: Facts.TypeRules },
	});
	const shapes = probe({
		id: "reads-shapes",
		code: "footnote-source-unknown",
		scope: "document",
		reads: { shapes: Facts.Shapes },
		give: ({ values }) => {
			seen.push(values.shapes as Readonly<Record<string, ResolvedShape>>);
			return [];
		},
	});
	const mine = probe({
		id: "reads-document-shape",
		code: "superseded-by-orphan",
		scope: "document",
		reads: { shape: Facts.DocumentShape },
	});
	const engine = yield* makePinned(
		{ disabledChecks: NO_GIT_CHECKS },
		{ checks: [rules.check, shapes.check, mine.check] },
	);
	yield* committing(engine, [pinned(inputsAt(ROOT, { config: configOf(TYPES()) }))]);
	const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
	return { engine, first, seen, rules, shapes, mine };
});

const reconfigure = (engine: EngineShape, config: OkfitConfig) =>
	engine.dispatch(eventOf([pinned(inputsAt(ROOT, { config }))], { validate: [ROOT], tier: "edit" }));

describe("the resolved shapes as facts", () => {
	it.effect("the first event runs each reader once for every document", () =>
		Effect.gen(function* () {
			const { first } = yield* started;
			assert.deepStrictEqual(
				runs(first),
				[
					...expected("reads-rules", ALL),
					...expected("reads-shapes", ALL),
					...expected("reads-document-shape", ALL),
				].sort(),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("Facts.Shapes holds the resolved shape of each type that declares one, and no other", () =>
		Effect.gen(function* () {
			const { seen } = yield* started;
			const shapes = seen[0];
			assert.deepStrictEqual(Object.keys(shapes ?? {}).sort(), ["Module", "Note"]);
			assert.strictEqual(shapes?.Module?.type, "Module");
			assert.deepStrictEqual(shapes?.Module?.order, ["purpose", "limits"]);
			assert.deepStrictEqual(
				shapes?.Module?.sections.map((section) => [section.id, section.heading, section.slugs]),
				[
					["purpose", "Purpose", ["purpose"]],
					["limits", "Limits", ["limits"]],
				],
			);
			assert.deepStrictEqual(shapes?.Module?.notes, []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a resolution note rides the fact: an order entry naming no section is set aside and noted", () =>
		Effect.gen(function* () {
			const { engine, seen } = yield* started;
			yield* reconfigure(
				engine,
				configOf({
					...TYPES(),
					Module: { shape: { ...MODULE_SHAPE, order: ["purpose", "limits", "typo"] } },
				}),
			);
			const shapes = seen.at(-1);
			assert.deepStrictEqual(shapes?.Module?.order, ["purpose", "limits"]);
			assert.deepStrictEqual(shapes?.Module?.notes, [{ _tag: "order-entry-unknown", id: "typo" }]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("editing one type's shape moves Shapes and no TypeRules reader, and DocumentShape only for that type", () =>
		Effect.gen(function* () {
			const { engine } = yield* started;
			const outcome = yield* reconfigure(
				engine,
				configOf({
					...TYPES(),
					Module: {
						shape: {
							...MODULE_SHAPE,
							sections: { ...MODULE_SHAPE.sections, extra: { heading: "Extra" } },
						},
					},
				}),
			);
			// The readers of the type rules did not rerun; the reader of the bundle's shapes did, for every document (one
			// projection, one revision); the reader of a document's own shape did, for the two Module documents only.
			assert.deepStrictEqual(
				runs(outcome),
				[...expected("reads-shapes", ALL), ...expected("reads-document-shape", ["a.md", "c.md"])].sort(),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("switching a type's shape off removes it from Shapes and reruns that type's documents only", () =>
		Effect.gen(function* () {
			const { engine, seen } = yield* started;
			const outcome = yield* reconfigure(engine, configOf({ ...TYPES(), Note: { shape: false } }));
			assert.deepStrictEqual(Object.keys(seen.at(-1) ?? {}), ["Module"]);
			assert.deepStrictEqual(
				runs(outcome),
				[...expected("reads-shapes", ALL), ...expected("reads-document-shape", ["b.md"])].sort(),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit of a key the shape does not hold moves TypeRules and no shape reader", () =>
		Effect.gen(function* () {
			const { engine } = yield* started;
			const outcome = yield* reconfigure(engine, configOf({ ...TYPES(), Plain: { required: ["title"] } }));
			assert.deepStrictEqual(runs(outcome), expected("reads-rules", ALL));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a config rebuilt from the same declarations moves nothing", () =>
		Effect.gen(function* () {
			const { engine } = yield* started;
			const outcome = yield* reconfigure(engine, configOf(structuredClone(TYPES())));
			assert.deepStrictEqual(runs(outcome), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an unrelated config key moves no reader of either", () =>
		Effect.gen(function* () {
			const { engine } = yield* started;
			const outcome = yield* reconfigure(engine, configOf(TYPES(), { bundle: { path: "elsewhere" } }));
			assert.deepStrictEqual(runs(outcome), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a prose edit reruns no reader of a shape; a type edit reruns that document's reader only", () =>
		Effect.gen(function* () {
			const { engine, mine } = yield* started;
			const prose = yield* engine.dispatch(
				eventOf([opened(A, of("Module", "A").replace("Body.", "More prose."))], { validate: [ROOT], tier: "edit" }),
			);
			// The document's own shape is read again (the parse moved) and is equal, so its reader does not rerun.
			assert.deepStrictEqual(runs(prose), []);
			const retyped = yield* engine.dispatch(
				eventOf([opened(A, of("Plain", "A"))], { validate: [ROOT], tier: "edit" }),
			);
			assert.deepStrictEqual(runs(retyped), expected("reads-document-shape", ["a.md"]));
			assert.strictEqual(mine.runs.filter((file) => file === "a.md").length, 2);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a document that leaves the bundle takes its shape member with it", () =>
		Effect.gen(function* () {
			const { engine } = yield* started;
			const labels = () =>
				Effect.map(engine.snapshot(), (graph) =>
					snapshotNodes(graph)
						.map(snapshotLabel)
						.filter((label) => label.startsWith("documentShape[")),
				);
			assert.lengthOf(yield* labels(), 4);
			const fs = yield* FileSystem.FileSystem;
			yield* fs.remove(A);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			yield* Effect.promise(macrotask);
			const left = yield* labels();
			assert.lengthOf(left, 3);
			assert.isFalse(left.some((label) => label.includes("a.md")));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
