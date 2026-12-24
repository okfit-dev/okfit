import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig, ResolvedShape } from "@okfit/core";
import { Facts } from "@okfit/core";
import { Effect } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt, opened } from "../utils/engine.js";

// The resolved shapes as a fact: `Facts.Shapes`, one projection for the bundle (S11), each type's shape resolved. A shape
// edit moves it, and so reruns every reader of it for every document; `TypeRules` carries no shape, so the edit moves no
// reader of the type rules.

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

/** Two readers, one per fact, and the engine they run in, validated once on the `full` tier. */
const started = Effect.gen(function* () {
	const seen: Array<ReadonlyMap<string, ResolvedShape>> = [];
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
			seen.push(values.shapes as ReadonlyMap<string, ResolvedShape>);
			return [];
		},
	});
	const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [rules.check, shapes.check] });
	yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: configOf(TYPES()) }))]);
	const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
	return { engine, first, seen, rules, shapes };
});

const reconfigure = (engine: EngineShape, config: OkfitConfig) =>
	engine.dispatch(eventOf([givenBundle(inputsAt(ROOT, { config }))], { validate: [ROOT], tier: "edit" }));

describe("the resolved shapes as facts", () => {
	it.effect("the first event runs each reader once for every document", () =>
		Effect.gen(function* () {
			const { first } = yield* started;
			assert.deepStrictEqual(runs(first), [...expected("reads-rules", ALL), ...expected("reads-shapes", ALL)].sort());
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("Facts.Shapes holds the resolved shape of each type that declares one, and no other", () =>
		Effect.gen(function* () {
			const { seen } = yield* started;
			const shapes = seen[0];
			assert.deepStrictEqual([...(shapes?.keys() ?? [])].sort(), ["Module", "Note"]);
			// A type no shape names, even one named like a member of Object, has none.
			assert.isUndefined(shapes?.get("Plain"));
			assert.isUndefined(shapes?.get("constructor"));
			assert.isUndefined(shapes?.get("__proto__"));
			assert.strictEqual(shapes?.get("Module")?.type, "Module");
			assert.deepStrictEqual(shapes?.get("Module")?.order, ["purpose", "limits"]);
			assert.deepStrictEqual(
				shapes?.get("Module")?.sections.map((section) => [section.id, section.heading, section.slugs]),
				[
					["purpose", "Purpose", ["purpose"]],
					["limits", "Limits", ["limits"]],
				],
			);
			assert.deepStrictEqual(shapes?.get("Module")?.notes, []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a type named like a member of Object is an entry like any other", () =>
		Effect.gen(function* () {
			const { engine, seen } = yield* started;
			const types = Object.fromEntries(["constructor", "__proto__"].map((name) => [name, { shape: NOTE_SHAPE }]));
			yield* reconfigure(engine, configOf(types));
			const shapes = seen.at(-1);
			assert.deepStrictEqual([...(shapes?.keys() ?? [])].sort(), ["__proto__", "constructor"]);
			assert.strictEqual(shapes?.get("__proto__")?.type, "__proto__");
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
			assert.deepStrictEqual(shapes?.get("Module")?.order, ["purpose", "limits"]);
			assert.deepStrictEqual(shapes?.get("Module")?.notes, [{ _tag: "order-entry-unknown", id: "typo" }]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"editing one type's shape moves Shapes, so its reader reruns for every document, and no TypeRules reader",
		() =>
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
				// projection, one revision), as S11 accepts: config edits are rare.
				assert.deepStrictEqual(runs(outcome), expected("reads-shapes", ALL));
			}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("switching a type's shape off removes it from Shapes and reruns its reader for every document", () =>
		Effect.gen(function* () {
			const { engine, seen } = yield* started;
			const outcome = yield* reconfigure(engine, configOf({ ...TYPES(), Note: { shape: false } }));
			assert.deepStrictEqual([...(seen.at(-1)?.keys() ?? [])], ["Module"]);
			assert.deepStrictEqual(runs(outcome), expected("reads-shapes", ALL));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit of a key the shape does not hold moves TypeRules and no shape reader", () =>
		Effect.gen(function* () {
			const { engine } = yield* started;
			const outcome = yield* reconfigure(engine, configOf({ ...TYPES(), Plain: { required: ["title"] } }));
			assert.deepStrictEqual(runs(outcome), expected("reads-rules", ALL));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"TypeRules holds only the keys a reader reads: a description, a guidance and a future key move no reader",
		() =>
			Effect.gen(function* () {
				const { engine } = yield* started;
				// A key no decode knows today, as a later release adds one (`scaffold`, say): written straight into the inputs.
				const future = { description: "Words.", guidance: "More words.", scaffold: { body: "x" } } as never;
				const outcome = yield* reconfigure(engine, configOf({ ...TYPES(), Plain: future }));
				assert.deepStrictEqual(runs(outcome), []);
				// Controls: each key a reader reads does move it.
				for (const key of [{ required: ["title"] }, { require_verified: true }, { fields: { owner: {} } }] as const) {
					const edited = yield* reconfigure(engine, configOf({ ...TYPES(), Plain: key as never }));
					assert.deepStrictEqual(runs(edited), expected("reads-rules", ALL), JSON.stringify(key));
					yield* reconfigure(engine, configOf(TYPES()));
				}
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

	it.effect("a prose edit, and a document changing type, rerun no reader of the bundle's shapes", () =>
		Effect.gen(function* () {
			const { engine } = yield* started;
			const prose = yield* engine.dispatch(
				eventOf([opened(A, of("Module", "A").replace("Body.", "More prose."))], { validate: [ROOT], tier: "edit" }),
			);
			assert.deepStrictEqual(runs(prose), []);
			const retyped = yield* engine.dispatch(
				eventOf([opened(A, of("Plain", "A"))], { validate: [ROOT], tier: "edit" }),
			);
			assert.deepStrictEqual(runs(retyped), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a shape edit reruns a reader of the scaffolds only when it changes a derived body", () =>
		Effect.gen(function* () {
			const scaffolds = probe({
				id: "reads-scaffolds",
				code: "scaffold-invalid",
				scope: "bundle",
				reads: { scaffolds: Facts.Scaffolds },
			});
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [scaffolds.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: configOf(TYPES()) }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			// What a section must hold is not in a body the scaffold derives.
			const linked = { sections: { summary: { heading: "Summary", min_links: 1 } } };
			const shaped = yield* reconfigure(engine, configOf({ ...TYPES(), Note: { shape: linked } }));
			assert.deepStrictEqual(runs(shaped), []);
			// The headings of the required sections are, so a shape switched off is another body.
			const off = yield* reconfigure(engine, configOf({ ...TYPES(), Note: { shape: false } }));
			assert.deepStrictEqual(runs(off), ["reads-scaffolds\0"]);
			// Control: another key the scaffold is derived from reruns it too.
			const required = yield* reconfigure(engine, configOf({ ...TYPES(), Plain: { required: ["owner"] } }));
			assert.deepStrictEqual(runs(required), ["reads-scaffolds\0"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
