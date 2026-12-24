import { assert, describe, it } from "@effect/vitest";
import type { SnapshotNode } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import { Effect, Graph, Option } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	bundleDropped,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
} from "../utils/engine.js";
import { macrotask } from "../utils/factGraph.js";
import { softwareProject } from "../utils/profiles.js";

// What a step's `RunResult` carries besides the lint findings comes from facts of the bundle: `legacyKeys` (a fact
// over the bundle fact), `signals` (a source the step stores, because hashing is effectful) and `migration` (a source
// per target, because it reads the Markdown that is not a concept). A profile's findings are no fact of them: they are
// the findings of the profile's checks, split out of the check report by the code's source.

const A = `${ROOT}/a.md`;
const LEGACY = `---\ntype: Module\ntitle: Legacy\nintegrity:\n---\n\n# Legacy\n\nBody.\n`;
const VERIFIED = `---\ntype: Module\ntitle: V\nverified:\n  - by: human:spencer\n    at: 2026-03-01T00:00:00Z\n---\n\n# V\n\nBody.\n`;
const SEED = { [A]: moduleConcept("A"), [`${ROOT}/legacy.md`]: LEGACY, [`${ROOT}/v.md`]: VERIFIED };

const nodeOf = (engine: EngineShape, name: string) =>
	Effect.map(engine.snapshot(), (graph): SnapshotNode | undefined =>
		Array.from(Graph.values(Graph.nodes(graph))).find(
			// A fact family's member is `name` with the root as its key; a source family's member is named `name[root]`.
			(node) => (node.name === name && node.key === ROOT) || node.name === `${name}[${ROOT}]`,
		),
	);

const started = () =>
	Effect.gen(function* () {
		const software = yield* softwareProject;
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [
			givenBundle(inputsAt(ROOT, { config: sessionConfig(), profile: Option.some(software) })),
		]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

const typed = (engine: EngineShape, text: string) =>
	engine.dispatch(eventOf([{ _tag: "DocumentOpened", path: A, text }], { validate: [ROOT], tier: "edit" }));

describe("the facts a step's report is assembled from", () => {
	it.effect(
		"the graph holds legacyKeys and signals for the bundle, and the report carries them and the profile's findings",
		() =>
			Effect.gen(function* () {
				const engine = yield* started();
				for (const name of ["legacyKeys", "signals"]) {
					assert.isDefined(yield* nodeOf(engine, name), name);
				}
				// Control: the profile's findings are no fact of the report any more; they are its checks' results.
				assert.isUndefined(yield* nodeOf(engine, "profileDiagnostics"));
				const result = Option.getOrThrow(yield* engine.result(ROOT));
				assert.deepStrictEqual(result.legacyKeys, ["legacy"]);
				assert.deepStrictEqual([...result.signals.keys()].sort(), ["a", "legacy", "v"]);
				assert.strictEqual(result.signals.get("v")?.integrity, "drifted");
				assert.deepStrictEqual(
					result.profileDiagnostics.map(({ code }) => code),
					["software-project/project-missing"],
				);
			}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a keystroke that changes none of them leaves their revisions, and one that does moves only that one", () =>
		Effect.gen(function* () {
			const engine = yield* started();
			const before = {
				legacyKeys: (yield* nodeOf(engine, "legacyKeys"))?.revision,
				signals: (yield* nodeOf(engine, "signals"))?.revision,
			};
			yield* typed(engine, moduleConcept("A", "More prose."));
			assert.strictEqual((yield* nodeOf(engine, "legacyKeys"))?.revision, before.legacyKeys);
			assert.strictEqual((yield* nodeOf(engine, "signals"))?.revision, before.signals);
			// Control: a legacy key in the edited concept moves `legacyKeys` and no other.
			yield* typed(engine, LEGACY.replace("Legacy", "A"));
			assert.notStrictEqual((yield* nodeOf(engine, "legacyKeys"))?.revision, before.legacyKeys);
			assert.deepStrictEqual(Option.getOrThrow(yield* engine.result(ROOT)).legacyKeys, ["a", "legacy"]);
			assert.strictEqual((yield* nodeOf(engine, "signals"))?.revision, before.signals);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
	it.effect("a root's migration report is released with the root, and another root's is kept", () =>
		Effect.gen(function* () {
			const OTHER = "/repo/okf2";
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [
				givenBundle(inputsAt(ROOT, { config: sessionConfig() })),
				givenBundle(inputsAt(OTHER, { config: sessionConfig() })),
			]);
			// `validate --target`: the report is stored under the root and the target the event asked for.
			yield* engine.dispatch(eventOf([], { validate: [ROOT, OTHER], tier: "full", target: "0.3" }));
			const held = () =>
				Effect.map(engine.snapshot(), (graph) =>
					Array.from(Graph.values(Graph.nodes(graph)))
						.map(FactGraph.label)
						.filter((label) => label.startsWith("migration[")),
				);
			// Each root's report is a member named for its root and target; the control that there is something to release.
			assert.deepStrictEqual((yield* held()).toSorted(), [
				`migration[${ROOT}\0${"0.3"}]`,
				`migration[${OTHER}\0${"0.3"}]`,
			]);
			yield* engine.dispatch(eventOf([bundleDropped()], { validate: "none", tier: "full" }));
			yield* Effect.promise(macrotask);
			assert.deepStrictEqual(yield* held(), [`migration[${OTHER}\0${"0.3"}]`]);
		}).pipe(
			Effect.provide(
				enginePlatform({
					...SEED,
					[`${ROOT}/index.md`]: '---\nokf_version: "0.2"\n---\n\n# Index\n',
					"/repo/okf2/index.md": '---\nokf_version: "0.2"\n---\n\n# Index\n',
					"/repo/okf2/a.md": moduleConcept("A"),
				}),
			),
		),
	);
});
