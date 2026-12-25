import { assert, describe, it } from "@effect/vitest";
import type { Recomputed } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import { MemoryFileSystem } from "@effected/memfs";
import { SpanCapture } from "@effected/plugin/testing";
import { Bundle } from "@okfit/core";
import { Cause, Deferred, Effect, Exit, Fiber, FileSystem, Graph, Option, Scheduler } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange, EngineEvent } from "../../src/engine/events.js";
import { singleBundleFolder } from "../../src/engine/given.js";
import type { ReferenceContext } from "../../src/validate/references.js";
import { ROOT, SEED, moduleConcept, sessionConfig, sourceOf } from "../utils/bundle.js";
import {
	BROKEN_SEED,
	NOW,
	NO_GIT_CHECKS,
	TWO_BROKEN_SEED,
	bundleDropped,
	countingGit,
	directDiagnostics,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	validatedOf,
} from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";
import { occurrences } from "../utils/occurrences.js";

const OTHER = "/repo/other";

/**
 * How many times one validation of `SEED` looks the bundle's root up (`realPath`): once per concept it holds, because
 * reading a concept resolves the root through the kit's `confineReal` (`readConfinedBytes`), plus once for the load
 * itself, which resolves the root's real path once for all of its reads (`Bundle.read`). It is not the
 * resource-location path (`locateResource` in `validate/repository.ts` resolves the project root and the bundle root,
 * but only for a concept with a `resource` value, and `SEED` has none): a probe with a third concept counted twelve
 * lookups over three events, not nine. The number moves with the bundle's concept count or with the loader's lookups.
 */
const ROOT_LOOKUPS_PER_VALIDATION = 3;
const make = () => makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
const names = (outcome: { readonly recomputed: ReadonlyArray<Recomputed> }) => outcome.recomputed.map(FactGraph.label);

describe("the engine's bundle layer", () => {
	it.effect("a given bundle validates to the diagnostics run gives", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const inputs = inputsAt();
			const outcome = yield* engine.dispatch(eventOf([givenBundle(inputs)], { validate: [ROOT] }));
			const expected = yield* directDiagnostics(inputs, "full");
			// Non-vacuity: the bundle has a finding to compare.
			assert.isAbove(expected.size, 0);
			assert.deepStrictEqual(yield* engine.bundleDiagnostics(ROOT), expected);
			const validated = validatedOf(outcome.bundles.get(ROOT));
			assert.deepStrictEqual(validated.current, expected);
			assert.deepStrictEqual([...validated.changed.keys()], ["a.md"]);
			assert.strictEqual(validated.bundle.concepts.size, 2);
			assert.isTrue(Option.isSome(yield* engine.bundle(ROOT)));
			assert.isTrue(Option.isSome(yield* engine.graph(ROOT)));
			assert.strictEqual(Option.getOrThrow(yield* engine.signals(ROOT)).size, 2);
			assert.strictEqual(Option.getOrThrow(yield* engine.result(ROOT)).bundle, validated.bundle);
		}).pipe(Effect.provide(enginePlatform(BROKEN_SEED()))),
	);

	it.effect("an untouched bundle is not loaded", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const outcome = yield* engine.dispatch(
				eventOf([givenBundle(inputsAt()), givenBundle(inputsAt(OTHER))], { validate: [ROOT] }),
			);
			assert.deepStrictEqual([...outcome.bundles.keys()], [ROOT]);
			assert.isTrue(Option.isNone(yield* engine.result(OTHER)));
			assert.strictEqual((yield* engine.bundleDiagnostics(OTHER)).size, 0);
			const log = names(outcome);
			assert.strictEqual(occurrences(log, `rendered[${ROOT}]`), 1, `rendered[${ROOT}]`);
			assert.isFalse(log.includes(`rendered[${OTHER}]`));
			assert.isFalse(log.includes(`byFile[${OTHER}]`));
		}).pipe(Effect.provide(enginePlatform({ ...BROKEN_SEED(), ...BROKEN_SEED(OTHER) }))),
	);

	it.effect("a document change reaches the next step", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }));
			assert.strictEqual((yield* engine.bundleDiagnostics(ROOT)).size, 0);

			// Committed but not validated: the outcome names no bundle.
			const buffered = yield* engine.dispatch(
				eventOf([{ _tag: "DocumentOpened", path: `${ROOT}/a.md`, text: moduleConcept("A", "See [C](c.md).") }], {
					validate: "none",
				}),
			);
			assert.strictEqual(buffered.bundles.size, 0);
			assert.strictEqual((yield* engine.bundleDiagnostics(ROOT)).size, 0);

			// "touched" with no change touches nothing.
			const idle = yield* engine.dispatch(eventOf([], { validate: "touched" }));
			assert.strictEqual(idle.bundles.size, 0);
			assert.strictEqual((yield* engine.bundleDiagnostics(ROOT)).size, 0);

			// The next step reads the buffer.
			const reported = validatedOf((yield* engine.dispatch(eventOf([], { validate: [ROOT] }))).bundles.get(ROOT));
			assert.deepStrictEqual([...reported.changed.keys()], ["a.md"]);
			assert.deepStrictEqual(
				reported.changed.get("a.md")?.map((diagnostic) => diagnostic.code),
				["broken-links"],
			);

			// A change with the default `validate` validates the document's own bundle in the same event.
			const fixed = yield* engine.dispatch(
				eventOf([{ _tag: "DocumentChanged", path: `${ROOT}/a.md`, text: moduleConcept("A", "See [B](b.md).") }]),
			);
			assert.deepStrictEqual([...validatedOf(fixed.bundles.get(ROOT)).changed.entries()], [["a.md", []]]);

			// A document outside every bundle touches none.
			const outside = yield* engine.dispatch(
				eventOf([{ _tag: "DocumentChanged", path: "/elsewhere/x.md", text: "x" }]),
			);
			assert.strictEqual(outside.bundles.size, 0);

			// Closing the buffer reverts to disk, and the closed document's own bundle is validated.
			const closed = yield* engine.dispatch(eventOf([{ _tag: "DocumentClosed", path: `${ROOT}/a.md` }]));
			assert.deepStrictEqual([...validatedOf(closed.bundles.get(ROOT)).changed.keys()], []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an unchanged result recomputes nothing downstream", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const first = yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }));
			// Positive control: the first step computes both facts, so the second event's log could have held byFile.
			assert.strictEqual(occurrences(names(first), `rendered[${ROOT}]`), 1, `rendered[${ROOT}]`);
			assert.strictEqual(occurrences(names(first), `byFile[${ROOT}]`), 1, `byFile[${ROOT}]`);
			const second = yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
			assert.strictEqual(occurrences(names(second), `rendered[${ROOT}]`), 1, `rendered[${ROOT}]`);
			assert.isFalse(names(second).includes(`byFile[${ROOT}]`));
			// And a step that does change the list reaches byFile again.
			yield* engine.dispatch(
				eventOf([{ _tag: "DocumentOpened", path: `${ROOT}/b.md`, text: moduleConcept("B", "See [Z](z.md).") }], {
					validate: "none",
				}),
			);
			const third = yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
			assert.strictEqual(occurrences(names(third), `byFile[${ROOT}]`), 1, `byFile[${ROOT}]`);
		}).pipe(Effect.provide(enginePlatform(BROKEN_SEED()))),
	);

	it.effect("changed lists only the files whose diagnostics differ", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const first = validatedOf(
				(yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }))).bundles.get(ROOT),
			);
			assert.deepStrictEqual([...first.changed.keys()].sort(), ["a.md", "b.md"]);
			const second = validatedOf(
				(yield* engine.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: `${ROOT}/a.md`, text: moduleConcept("A", "See [B](b.md).") }]),
				)).bundles.get(ROOT),
			);
			assert.deepStrictEqual([...second.changed.entries()], [["a.md", []]]);
			assert.deepStrictEqual([...second.current.keys()], ["b.md"]);
		}).pipe(Effect.provide(enginePlatform(TWO_BROKEN_SEED))),
	);

	it.effect("a step that fails is a value and keeps the last result", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const fs = yield* FileSystem.FileSystem;
			yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }));
			const before = yield* engine.bundleDiagnostics(ROOT);
			assert.isAbove(before.size, 0);

			yield* fs.remove(ROOT, { recursive: true });
			const failed = yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
			const outcome = failed.bundles.get(ROOT);
			assert.strictEqual(outcome?._tag, "Failed");
			if (outcome?._tag === "Failed") assert.strictEqual(outcome.error._tag, "BundleRootNotFoundError");
			assert.deepStrictEqual(yield* engine.bundleDiagnostics(ROOT), before);
			assert.isTrue(Option.isSome(yield* engine.bundle(ROOT)));

			for (const [file, text] of Object.entries(BROKEN_SEED())) {
				yield* fs.makeDirectory(ROOT, { recursive: true });
				yield* fs.writeFileString(file, text as string);
			}
			const restored = validatedOf((yield* engine.dispatch(eventOf([], { validate: [ROOT] }))).bundles.get(ROOT));
			assert.strictEqual(restored.changed.size, 0);
			assert.deepStrictEqual(yield* engine.bundleDiagnostics(ROOT), before);
		}).pipe(Effect.provide(enginePlatform(BROKEN_SEED()))),
	);

	it.effect("a defect in a step is still a defect, and the queue moves on", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: "none" }));
			const exit = yield* Effect.exit(engine.dispatch(eventOf([], { validate: [ROOT] })));
			assert.isTrue(Exit.isFailure(exit));
			if (Exit.isFailure(exit)) assert.isTrue(Cause.hasDies(exit.cause));
			const next = yield* engine.dispatch(eventOf([], { validate: "none" }));
			assert.strictEqual(next.sequence, 3);
		}).pipe(
			Effect.provide(
				enginePlatform(SEED, { faults: { realPath: MemoryFileSystem.die("the probed filesystem was called") } }),
			),
		),
	);

	describe("the queue", () => {
		it.effect("events run one at a time in arrival order", () => {
			// The gate parks the first step's root lookup; a step that did not wait its turn would reach the lookup meanwhile.
			const gate = MemoryFileSystem.gate({ path: ROOT, times: 1 });
			return Effect.gen(function* () {
				const engine = yield* make();
				// Each fork runs until it parks at the gate or waits its turn, so the later ones have had their chance.
				const first = yield* Effect.forkChild(
					engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] })),
					{
						startImmediately: true,
					},
				);
				const second = yield* Effect.forkChild(engine.dispatch(eventOf([], { validate: [ROOT] })), {
					startImmediately: true,
				});
				const third = yield* Effect.forkChild(engine.dispatch(eventOf([], { validate: [ROOT] })), {
					startImmediately: true,
				});
				// Non-vacuity: the first step is parked at the gate while the other two have been sent, and only its lookup
				// has reached the member.
				assert.isTrue(yield* Deferred.isDone(gate.arrived));
				assert.strictEqual(gate.calls, 1);
				yield* Deferred.succeed(gate.release, undefined);
				const outcomes = [yield* Fiber.join(first), yield* Fiber.join(second), yield* Fiber.join(third)];
				assert.deepStrictEqual(
					outcomes.map((outcome) => outcome.sequence),
					[1, 2, 3],
				);
				for (const outcome of outcomes) validatedOf(outcome.bundles.get(ROOT));
				assert.deepStrictEqual(gate.arrivedWhileHolding, []);
				assert.strictEqual(gate.peak, 1);
				// Non-vacuity: every later event did reach the lookup. `gate.calls` counts every `realPath` call on any path, so it
				// cannot show that each event looked the root up; `gate.callsTo(ROOT)` can. Each of the three events validates
				// the bundle, and a validation looks the root up `ROOT_LOOKUPS_PER_VALIDATION` times, so a step that never arrived
				// leaves the two checks above holding for nothing and this count short.
				assert.strictEqual(gate.callsTo(ROOT), 3 * ROOT_LOOKUPS_PER_VALIDATION);
			}).pipe(Effect.provide(enginePlatform(SEED, { faults: { realPath: gate } })));
		});

		it.effect("the changes of two events never interleave, whichever lane each takes", () => {
			const FILES = ["a.md", "b.md", "c.md"];
			// One event writes the files in order and the other in reverse, so two events that take turns leave a mix.
			const written = (writer: string, files: ReadonlyArray<string>): ReadonlyArray<EngineChange> =>
				files.map((file) => ({
					_tag: "DocumentOpened",
					path: `${ROOT}/${file}`,
					text: moduleConcept(file, writer),
				}));
			// A fiber yields after every operation, so two events that are not held apart take turns between changes.
			return Effect.gen(function* () {
				const engine = yield* make();
				// The mixed event adds a folder, so it takes the step queue; the other only edits buffers.
				const mixed = yield* Effect.forkChild(
					engine.dispatch(eventOf([...written("mixed", FILES), givenBundle(inputsAt())], { validate: "none" })),
				);
				const edit = yield* Effect.forkChild(
					engine.dispatch(eventOf(written("edit", [...FILES].reverse()), { validate: "none" })),
				);
				yield* Fiber.join(mixed);
				yield* Fiber.join(edit);
				const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
				const bundle = validatedOf(outcome.bundles.get(ROOT)).bundle;
				// Non-vacuity: every file has a source to read the writer from.
				for (const file of FILES) assert.isDefined(sourceOf(bundle, file), file);
				const writers = FILES.map((file) => ((sourceOf(bundle, file) ?? "").includes("mixed") ? "mixed" : "edit"));
				// Non-vacuity: the files have a writer each, and it is one of the two.
				assert.strictEqual(writers.length, 3);
				assert.strictEqual(new Set(writers).size, 1, `files written by ${writers.join(", ")}`);
			}).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 1), Effect.provide(enginePlatform(SEED)));
		});

		it.effect("a document change does not wait for a step in flight, and a validation does", () => {
			const gate = MemoryFileSystem.gate({ path: ROOT, times: 1 });
			return Effect.gen(function* () {
				const engine = yield* make();
				const stepping = yield* Effect.forkChild(
					engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] })),
				);
				// The step is in flight once it is held at the gate.
				yield* Deferred.await(gate.arrived);
				assert.isUndefined(stepping.pollUnsafe());
				const buffered = yield* engine.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: `${ROOT}/a.md`, text: moduleConcept("A") }], { validate: "none" }),
				);
				// Non-vacuity: the step was still held when the edit returned, so it had committed no validation either.
				assert.isUndefined(stepping.pollUnsafe());
				assert.isTrue(Option.isNone(yield* engine.result(ROOT)));
				assert.strictEqual(buffered.bundles.size, 0);
				const waiting = yield* Effect.forkChild(engine.dispatch(eventOf([], { validate: [ROOT] })), {
					startImmediately: true,
				});
				yield* Deferred.succeed(gate.release, undefined);
				const outcomes = [yield* Fiber.join(stepping), yield* Fiber.join(waiting)];
				assert.deepStrictEqual(
					outcomes.map((outcome) => outcome.sequence),
					[1, 3],
				);
				// The waiting validation began its own load only after the held one ended.
				assert.deepStrictEqual(gate.arrivedWhileHolding, []);
				assert.strictEqual(gate.peak, 1);
			}).pipe(Effect.provide(enginePlatform(SEED, { faults: { realPath: gate } })));
		});

		it.effect("the probe sees two loads that overlap (control)", () => {
			const gate = MemoryFileSystem.gate({ path: ROOT, times: 1 });
			return Effect.gen(function* () {
				const loads = [
					yield* Effect.forkChild(Bundle.load({ root: ROOT }), { startImmediately: true }),
					yield* Effect.forkChild(Bundle.load({ root: ROOT }), { startImmediately: true }),
				];
				yield* Deferred.succeed(gate.release, undefined);
				yield* Fiber.joinAll(loads);
				// The second load reached the lookup while the first was parked: the gate records what an overlap looks like.
				assert.isAbove(gate.arrivedWhileHolding.length, 0);
				assert.strictEqual(gate.peak, 2);
			}).pipe(Effect.provide(enginePlatform(SEED, { faults: { realPath: gate } })));
		});
	});

	describe("the git tier", () => {
		const legacy = `---\ntype: Module\ntitle: L\ngenerated:\n  by: human:okfit-test\n  at: 2020-01-01T00:00:00Z\n---\n\n# L\n\nBody.\n`;
		const seed = { ...SEED, [`${ROOT}/legacy.md`]: legacy };
		const driftOn = inputsAt(ROOT, { config: sessionConfig({ generated_at_drift: "info" }) });

		it.effect("the edit tier skips the git tier", () => {
			const counting = countingGit();
			return Effect.gen(function* () {
				const engine = yield* make();
				const outcome = yield* engine.dispatch(eventOf([givenBundle(driftOn)], { validate: [ROOT], tier: "edit" }));
				assert.strictEqual(validatedOf(outcome.bundles.get(ROOT)).bundle.concepts.size, 3);
				assert.strictEqual(counting.calls(), 0);
			}).pipe(Effect.provide(enginePlatform(seed, counting)));
		});

		it.effect("the full tier reaches it (control)", () => {
			const counting = countingGit();
			return Effect.gen(function* () {
				const engine = yield* make();
				const { spans } = yield* SpanCapture.run(
					engine.dispatch(eventOf([givenBundle(driftOn)], { validate: [ROOT], tier: "full" })),
				);
				assert.isAbove(counting.calls(), 0);
				// The double dies at its first call. The git tier is a check now, so that is a finding naming it, not the
				// dispatch's failure (one document is on the tier, so the finding is its own) ...
				const found = (yield* engine.bundleDiagnostics(ROOT)).get("legacy.md") ?? [];
				assert.isTrue(found.some(({ message }) => message.includes('check "generated-at-drift-git" failed')));
				// ... and the defect is not lost: the check's span ends as a defect, where a body check that ran well ends well.
				const outcomes = spans
					.filter((span) => span.name === "Check.run")
					.map((span) => `${String(span.attributes.get("okfit.check.id"))}:${span.outcome}`);
				assert.strictEqual(occurrences(outcomes, "generated-at-drift-git:defect"), 1, "generated-at-drift-git:defect");
				// The body check runs once for each of the three documents; the git check only for the one on the tier.
				assert.strictEqual(
					occurrences(outcomes, "generated-at-drift-body:success"),
					3,
					"generated-at-drift-body:success",
				);
			}).pipe(Effect.provide(enginePlatform(seed, counting)));
		});
	});

	it.effect("removing its folder clears the bundle", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }));
			assert.isAbove((yield* engine.bundleDiagnostics(ROOT)).size, 0);
			const firstRevision = yield* engine.configRevision(ROOT);
			assert.isAbove(firstRevision, 0);
			const outcome = yield* engine.dispatch(eventOf([bundleDropped()], { validate: [ROOT] }));
			assert.strictEqual(outcome.bundles.size, 0);
			assert.isTrue(Option.isNone(yield* engine.result(ROOT)));
			assert.isTrue(Option.isNone(yield* engine.bundle(ROOT)));
			assert.strictEqual((yield* engine.bundleDiagnostics(ROOT)).size, 0);
			// The members the bundle held are gone from the graph (the registry drops them on its next turn), and adding
			// it again starts clean.
			yield* Effect.promise(macrotask);
			const held = snapshotNodes(yield* engine.snapshot()).filter((node) => node.key === ROOT);
			assert.deepStrictEqual(held, []);
			const again = validatedOf(
				(yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }))).bundles.get(ROOT),
			);
			assert.deepStrictEqual([...again.changed.keys()], ["a.md"]);
			// A revision is never repeated, so the bundle that came back does not read as the one that left.
			assert.isAbove(yield* engine.configRevision(ROOT), firstRevision);
		}).pipe(Effect.provide(enginePlatform(BROKEN_SEED()))),
	);

	it.effect("a bundle given again unchanged leaves the revision where it was", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const inputs = inputsAt();
			yield* engine.dispatch(eventOf([givenBundle(inputs)], { validate: "none" }));
			yield* engine.dispatch(eventOf([givenBundle(inputs)], { validate: "none" }));
			const once = yield* engine.configRevision(ROOT);
			assert.isAbove(once, 0);
			yield* engine.dispatch(eventOf([givenBundle(inputs)], { validate: "none" }));
			assert.strictEqual(yield* engine.configRevision(ROOT), once);
			// Equal inputs in new objects are the same inputs; other ones move the revision.
			yield* engine.dispatch(eventOf([givenBundle({ ...inputs })], { validate: "none" }));
			assert.strictEqual(yield* engine.configRevision(ROOT), once);
			yield* engine.dispatch(eventOf([givenBundle({ ...inputs, projectRoot: "/" })], { validate: "none" }));
			assert.isAbove(yield* engine.configRevision(ROOT), once);
			assert.strictEqual(yield* engine.configRevision("/repo/never-given"), 0);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reference contexts are found whichever way the caller spells the root", () => {
		const referring = {
			[`${ROOT}/a.md`]: "---\ntype: Module\ntitle: A\nresource: shared:x.md\n---\n\n# A\n\nBody.\n",
		};
		const context: ReferenceContext = {
			references: new Map([
				["shared", { name: "shared", repo: "acme/knowledge", path: "", local: Option.none(), missing: false }],
			]),
			loaded: new Map(),
			localOnly: new Set(),
			declaredIn: "project",
		};
		const codesFor = (key: string) =>
			Effect.gen(function* () {
				const engine = yield* make();
				const { given, ...folder } = singleBundleFolder(inputsAt());
				if (given === undefined) return assert.fail("the folder was given no set");
				const contexts = new Map([[key, context]]);
				const outcome = yield* engine.dispatch(
					eventOf([{ _tag: "FolderAdded", folder: { ...folder, given: { ...given, contexts } } }], {
						validate: [ROOT],
					}),
				);
				return [...validatedOf(outcome.bundles.get(ROOT)).current.values()]
					.flat()
					.map((diagnostic) => diagnostic.code)
					.filter((code) => code.startsWith("reference-"));
			});
		return Effect.gen(function* () {
			const spellings = [
				// Control: the root spelled the way the engine resolves it.
				[ROOT, ["reference-not-mounted"]],
				[`${ROOT}/`, ["reference-not-mounted"]],
				["/repo/./okf", ["reference-not-mounted"]],
				// A key naming another bundle reaches nothing.
				["/repo/other", []],
			] as const;
			for (const [key, expected] of spellings) {
				assert.deepStrictEqual(yield* codesFor(key), [...expected], `references keyed "${key}"`);
			}
		}).pipe(Effect.provide(enginePlatform(referring)));
	});

	it.effect("a root no folder reaches is not validated", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
			assert.strictEqual(outcome.bundles.size, 0);
			assert.strictEqual(outcome.sequence, 1);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("the snapshot is acyclic and names the sources", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }));
			const snapshot = yield* engine.snapshot();
			assert.isTrue(Graph.isAcyclic(snapshot));
			const labels = snapshotNodes(snapshot).map(FactGraph.label);
			for (const label of [`inputs:${ROOT}`, `result:${ROOT}`, "documents", `rendered[${ROOT}]`, `byFile[${ROOT}]`]) {
				assert.include(labels, label);
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a dispatch emits Engine.dispatch and Engine.bundleStep spans without a path", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const event: EngineEvent = eventOf([givenBundle(inputsAt())], { validate: [ROOT], tier: "edit" });
			const { spans } = yield* SpanCapture.run(engine.dispatch(event));
			const dispatch = spans.find((span) => span.name === "Engine.dispatch");
			const step = spans.find((span) => span.name === "Engine.bundleStep");
			assert.isDefined(dispatch);
			assert.isDefined(step);
			assert.deepStrictEqual(step?.parent, Option.some("Engine.dispatch"));
			// Positive control: the attributes are there to be read.
			assert.strictEqual(dispatch?.attributes.get("okfit.tier"), "edit");
			assert.strictEqual(dispatch?.attributes.get("okfit.changes.count"), 1);
			assert.strictEqual(dispatch?.attributes.get("okfit.bundles.count"), 1);
			assert.strictEqual(dispatch?.attributes.get("okfit.rejected.count"), 0);
			assert.isAbove(Number(dispatch?.attributes.get("okfit.recomputed.count")), 0);
			assert.strictEqual(step?.attributes.get("okfit.tier"), "edit");
			for (const span of [dispatch, step]) {
				for (const [key, value] of span?.attributes ?? []) {
					// The telemetry contract: an okfit span's keys are okfit.<name>, lower case.
					assert.match(key, /^okfit(\.[a-z][a-z0-9_]*)+$/, `${span?.name} attribute ${key}`);
					assert.isTrue(typeof value === "number" || key === "okfit.tier", `${span?.name} attribute ${key}`);
					assert.isFalse(String(value).includes(ROOT), `${span?.name} attribute ${key}`);
				}
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	// An engine built inside a span (a tool call, a command) must not take that span as the parent of its steps: a step
	// runs under the dispatch that asked for it, whoever built the engine.
	it.effect("a step's spans sit under the dispatch when the engine was built inside a span", () =>
		Effect.gen(function* () {
			const event: EngineEvent = eventOf([givenBundle(inputsAt())], { validate: [ROOT], tier: "edit" });
			const { spans } = yield* SpanCapture.run(
				Effect.gen(function* () {
					const engine = yield* make().pipe(Effect.withSpan("Outer.build"));
					yield* engine.dispatch(event).pipe(Effect.withSpan("Outer.call"));
				}),
			);
			const named = (name: string) => {
				const found = spans.filter((span) => span.name === name);
				assert.strictEqual(found.length, 1, name);
				return found[0] as (typeof spans)[number];
			};
			assert.deepStrictEqual(named("Engine.dispatch").parent, Option.some("Outer.call"));
			assert.deepStrictEqual(named("Engine.bundleStep").parent, Option.some("Engine.dispatch"));
			assert.deepStrictEqual(named("Validate.run").parent, Option.some("Engine.bundleStep"));
			// Nothing the engine opened descends from the span that built it.
			for (const span of spans.filter((candidate) => /^(Engine|Validate)\./.test(candidate.name))) {
				assert.notInclude(SpanCapture.ancestorNames(spans, span), "Outer.build", span.name);
			}
			// Positive control: the builder's span exists and the chain read really reaches the caller's.
			named("Outer.build");
			assert.deepStrictEqual(SpanCapture.ancestorNames(spans, named("Validate.run")), [
				"Engine.bundleStep",
				"Engine.dispatch",
				"Outer.call",
			]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	// The stack frame a span leaves in the context is captured with it: kept, a failure would name the builder's span.
	it.effect("a step's failure renders through the span that dispatched it, not the one that built the engine", () =>
		Effect.gen(function* () {
			const engine = yield* make().pipe(Effect.withSpan("Outer.build"));
			const event: EngineEvent = eventOf([givenBundle(inputsAt())], { validate: [ROOT], tier: "edit" });
			const exit = yield* Effect.exit(engine.dispatch(event).pipe(Effect.withSpan("Outer.call")));
			if (Exit.isSuccess(exit)) return assert.fail("the step did not fail");
			const rendered = Cause.pretty(exit.cause);
			assert.include(rendered, "Outer.call");
			assert.notInclude(rendered, "Outer.build");
		}).pipe(
			Effect.provide(
				enginePlatform(SEED, { faults: { realPath: MemoryFileSystem.die("the probed filesystem was called") } }),
			),
		),
	);

	// The lane decides the span: a buffer edit (document changes, validating nothing) takes the edit lane and opens
	// none, so a language server's keystrokes add no root span; a step-queue event opens `Engine.dispatch`. The
	// first half fails if the edit lane starts a span again, the second if the step queue stops opening one.
	it.effect("a buffer edit opens no span and an event on the step queue opens Engine.dispatch", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const open: EngineEvent = eventOf(
				[{ _tag: "DocumentOpened", path: `${ROOT}/a.md`, text: moduleConcept("A", "See [C](c.md).") }],
				{ validate: "none" },
			);
			const edit = yield* SpanCapture.run(engine.dispatch(open));
			assert.deepStrictEqual(
				edit.spans.map((span) => span.name),
				[],
			);
			// Positive control: the same engine opens the span for a folder change, which is a step event.
			const step = yield* SpanCapture.run(engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: "none" })));
			assert.deepStrictEqual(
				step.spans.map((span) => span.name),
				["Engine.dispatch"],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	// A buffer edit opens no span of its own, so nothing it does may annotate: `annotateCurrentSpan` there would land on
	// whatever span the caller has open. The caller's span is the only one, with no attribute and no child. The step
	// event beside it annotates its own span, never the caller's.
	it.effect("a buffer edit adds no attribute and no child to the caller's span", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			const open: EngineEvent = eventOf(
				[{ _tag: "DocumentOpened", path: `${ROOT}/a.md`, text: moduleConcept("A", "See [C](c.md).") }],
				{ validate: "none" },
			);
			const edit = yield* SpanCapture.run(engine.dispatch(open).pipe(Effect.withSpan("Caller")));
			assert.deepStrictEqual(
				edit.spans.map((span) => span.name),
				["Caller"],
			);
			assert.strictEqual(edit.spans[0]?.attributes.size, 0);
			// Positive control: a step event under the same caller gains a child, and the caller still gains no attribute.
			const step = yield* SpanCapture.run(
				engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: "none" })).pipe(Effect.withSpan("Caller")),
			);
			assert.deepStrictEqual(
				step.spans.map((span) => span.name),
				["Caller", "Engine.dispatch"],
			);
			assert.strictEqual(step.spans[0]?.attributes.size, 0);
			assert.isAbove(step.spans[1]?.attributes.size ?? 0, 0);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("migration", () => {
	const undeclared = { ...SEED, [`${ROOT}/index.md`]: "# Index\n\n- [A](a.md)\n- [B](b.md)\n" };
	const targeted = () => makeGivenEngine({ disabledChecks: NO_GIT_CHECKS, migrationTarget: "0.3" });
	const declaring = '---\nokf_version: "0.3"\n---\n\n# Index\n\n- [A](a.md)\n- [B](b.md)\n';

	it.effect("planMigration plans over the open buffers, and is None without a target or a folder", () =>
		Effect.gen(function* () {
			const engine = yield* targeted();
			assert.isTrue(Option.isNone(yield* engine.planMigration(ROOT, { now: NOW })));
			yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: "none" }));
			const plan = Option.getOrThrow(yield* engine.planMigration(ROOT, { now: NOW }));
			assert.deepStrictEqual(
				plan.edits.map((edit) => edit.path),
				["index.md"],
			);
			// A buffer that declares the version is read in place of the disk: nothing is left to plan.
			yield* engine.dispatch(
				eventOf([{ _tag: "DocumentOpened", path: `${ROOT}/index.md`, text: declaring }], { validate: "none" }),
			);
			assert.isTrue(Option.isNone(yield* engine.planMigration(ROOT, { now: NOW })));
			const without = yield* make();
			yield* without.dispatch(eventOf([givenBundle(inputsAt())], { validate: "none" }));
			assert.isTrue(Option.isNone(yield* without.planMigration(ROOT, { now: NOW })));
		}).pipe(Effect.provide(enginePlatform(undeclared))),
	);

	it.effect("the migration findings of a step follow the engine's target", () =>
		Effect.gen(function* () {
			const engine = yield* targeted();
			const outcome = yield* engine.dispatch(eventOf([givenBundle(inputsAt())], { validate: [ROOT] }));
			const codes = [...validatedOf(outcome.bundles.get(ROOT)).current.values()].flat().map((d) => d.source);
			assert.include(codes, "migrate");
			const event = yield* engine.dispatch(
				eventOf([{ _tag: "DocumentOpened", path: `${ROOT}/index.md`, text: declaring }]),
			);
			const after = [...validatedOf(event.bundles.get(ROOT)).current.values()].flat().map((d) => d.source);
			assert.isFalse(after.includes("migrate"));
		}).pipe(Effect.provide(enginePlatform(undeclared))),
	);
});
