import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemFaults } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { Bundle, OkfitConfig } from "@okfit/core";
import { Deferred, Effect, Fiber, FileSystem, Option } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { RenderedDiagnostic } from "../../src/render/sort.js";
import { UNDECLARED_PROJECT, V02_PROJECT, V03_PROJECT } from "../fixtures/bundles.js";
import {
	ROOT,
	SEED,
	linkOutOnSecondOpen,
	moduleConcept,
	mountProject,
	sessionConfig,
	sourceOf,
} from "../utils/bundle.js";
import {
	NOW,
	NO_GIT_CHECKS,
	closed,
	committing,
	edited,
	enginePlatform,
	givenBundle,
	inputsAt,
	opened,
	validating,
} from "../utils/engine.js";
import { armableGate } from "../utils/folders.js";

// What a document session over one given bundle (folder and buffer events, a step per revalidation) shows
// beyond bundleLayer.test.ts, run through `dispatch`: buffers, disk changes, supersession, interruption, `configPath`
// and the migration report.

const make = (migrationTarget?: string) =>
	makeGivenEngine({ disabledChecks: NO_GIT_CHECKS, ...(migrationTarget === undefined ? {} : { migrationTarget }) });
const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;
const codesOf = (changed: ReadonlyMap<string, ReadonlyArray<{ readonly code: string }>>, file: string) =>
	changed.get(file)?.map((d) => d.code);

/** An engine with the shared test bundle in its folder and nothing validated yet. */
const bundleEngine = (overrides: Parameters<typeof inputsAt>[1] = {}, migrationTarget?: string) =>
	Effect.gen(function* () {
		const engine = yield* make(migrationTarget);
		yield* committing(engine, [givenBundle(inputsAt(ROOT, overrides))]);
		return engine;
	});

describe("a bundle driven as a document session", () => {
	it.effect("bundle, graph and signals are None before the first step and fill after it", () =>
		Effect.gen(function* () {
			const engine = yield* bundleEngine();
			assert.isTrue(Option.isNone(yield* engine.bundle(ROOT)));
			assert.isTrue(Option.isNone(yield* engine.graph(ROOT)));
			assert.isTrue(Option.isNone(yield* engine.signals(ROOT)));
			const first = yield* validating(engine);
			// A clean bundle reports nothing on its first step.
			assert.deepStrictEqual([...first.changed.keys()], []);
			assert.strictEqual(first.bundle.concepts.size, 2);
			assert.isTrue(Option.isSome(yield* engine.bundle(ROOT)));
			assert.isTrue(Option.isSome(yield* engine.graph(ROOT)));
			const signals = Option.getOrThrow(yield* engine.signals(ROOT));
			assert.deepStrictEqual([...signals.keys()].sort(), [...first.bundle.concepts.keys()].sort());
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a harmless change to B reports nothing, while a breaking change to B reports B (positive control)", () =>
		Effect.gen(function* () {
			const engine = yield* bundleEngine();
			yield* validating(engine);
			const harmless = yield* validating(engine, [opened(B, moduleConcept("B", "Reworded body, no links."))]);
			assert.strictEqual(harmless.changed.size, 0);
			const breaking = yield* validating(engine, [edited(B, moduleConcept("B", "See [Z](z.md)."))]);
			assert.deepStrictEqual([...breaking.changed.keys()], ["b.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("closing an unsaved broken document reverts to disk: A -> []", () =>
		Effect.gen(function* () {
			const engine = yield* bundleEngine();
			yield* validating(engine);
			const broken = yield* validating(engine, [opened(A, moduleConcept("A", "See [C](c.md)."))]);
			assert.deepStrictEqual(codesOf(broken.changed, "a.md"), ["broken-links"]);
			const reverted = yield* validating(engine, [closed(A)]);
			assert.deepStrictEqual([...reverted.changed.entries()], [["a.md", []]]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a file that is not open, whose link target is deleted on disk, is reported", () =>
		Effect.gen(function* () {
			const engine = yield* bundleEngine();
			yield* validating(engine);
			const fs = yield* FileSystem.FileSystem;
			yield* fs.remove(B);
			const after = yield* validating(engine);
			assert.deepStrictEqual([...after.changed.keys()], ["a.md"]);
			assert.deepStrictEqual(codesOf(after.changed, "a.md"), ["broken-links"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a step that started on older text cannot land after a newer one", () => {
		// The first underlying `realPath` of b.md (the confined read of a file that is not open resolves it, so it reaches
		// memfs) is held at the gate. `times: 1` holds that one call and lets any other through. a.md is open, so the overlay
		// serves it without touching memfs: the older step has already read a.md's older text when it stalls on b.md.
		const gate = MemoryFileSystem.gate({ path: B, times: 1 });
		const faults: MemoryFileSystemFaults = { realPath: gate };
		return Effect.gen(function* () {
			const engine = yield* bundleEngine();
			yield* committing(engine, [opened(A, moduleConcept("A", "See [B](b.md)."))]);
			const older = yield* Effect.forkChild(validating(engine));
			yield* Deferred.await(gate.arrived);
			// A buffer edit does not wait for the step in flight.
			yield* committing(engine, [edited(A, moduleConcept("A", "NEWER See [C](c.md)."))]);
			// The fork runs until it parks, waiting its turn behind the step in flight.
			const newer = yield* Effect.forkChild(validating(engine), { startImmediately: true });
			assert.isUndefined(newer.pollUnsafe());
			yield* Deferred.succeed(gate.release, undefined);
			const results = [yield* Fiber.join(older), yield* Fiber.join(newer)];
			const latest = Option.getOrThrow(yield* engine.bundle(ROOT));
			assert.include(sourceOf(latest, "a.md") ?? "", "NEWER");
			// The finding is published once, by the step that read the newer text.
			assert.strictEqual(results.filter((result) => result.changed.has("a.md")).length, 1);
			assert.isTrue(results[1]?.changed.has("a.md"));
		}).pipe(Effect.provide(enginePlatform(SEED, { faults })));
	});

	it.effect("a step interrupted mid-way publishes nothing: the next one reports the change exactly once", () => {
		const { gate, arm, disarm } = armableGate();
		const faults: MemoryFileSystemFaults = { realPath: gate };
		return Effect.gen(function* () {
			const engine = yield* bundleEngine();
			yield* validating(engine);
			yield* committing(engine, [opened(A, moduleConcept("A", "See [C](c.md)."))]);
			arm(B);
			// The step is held on b.md's first read, after it has read a.md's broken link. It is a full-tier step: an
			// edit-tier step re-reads only the open buffer a.md and never reaches b.md.
			const held = yield* Effect.forkChild(validating(engine, [], "full"));
			yield* Deferred.await(gate.arrived);
			yield* Fiber.interrupt(held);
			disarm();
			const again = yield* validating(engine);
			assert.deepStrictEqual([...again.changed.keys()], ["a.md"]);
			assert.deepStrictEqual(codesOf(again.changed, "a.md"), ["broken-links"]);
			// Non-vacuity: a step that follows reports nothing new, so the first report was the only one.
			assert.deepStrictEqual([...(yield* validating(engine)).changed.keys()], []);
		}).pipe(Effect.provide(enginePlatform(SEED, { faults })));
	});
});

describe("a bundle's configPath", () => {
	const staleSeed = {
		...SEED,
		[`${ROOT}/index.md`]: '---\nokf_version: "0.3"\n---\n\n# Index\n\n- [A](a.md)\n- [B](b.md)\n',
	};
	const staleMessage = (overrides: Parameters<typeof inputsAt>[1]) =>
		Effect.gen(function* () {
			const engine = yield* bundleEngine({ config: { ...sessionConfig(), okf_version: "0.2" }, ...overrides });
			const { current } = yield* validating(engine);
			return current.get("")?.find((d) => d.code === "config-okf-version-stale")?.message;
		}).pipe(Effect.provide(enginePlatform(staleSeed)));

	it.effect("names the config file the bundle was given", () =>
		Effect.gen(function* () {
			assert.include(
				yield* staleMessage({ configPath: "/repo/okfit.toml" }),
				'okf_version in /repo/okfit.toml is "0.2"',
			);
		}),
	);

	it.effect("without one the message reads 'in the config' (control)", () =>
		Effect.gen(function* () {
			assert.include(yield* staleMessage({}), 'okf_version in the config is "0.2"');
		}),
	);
});

describe("a bundle's migration report (#489)", () => {
	const migrating = (overrides: Parameters<typeof inputsAt>[1] = {}) =>
		bundleEngine({ config: OkfitConfig.DEFAULTS, ...overrides }, "0.3");
	type Entries = ReadonlyMap<string, ReadonlyArray<RenderedDiagnostic>>;
	const migrateOf = (current: Entries, file: string) => (current.get(file) ?? []).filter((d) => d.source === "migrate");
	const anyMigrate = (current: Entries) => [...current.keys()].filter((file) => migrateOf(current, file).length > 0);
	const FIXTURE = mountProject(V02_PROJECT);
	const WIDGET = `${ROOT}/modules/widget.md`;
	const INDEX = `${ROOT}/index.md`;
	const V03_INDEX = '---\nokf_version: "0.3"\ntitle: Acme\ndescription: Acme.\nlicense: CC-BY-4.0\n---\n\n# Acme\n';
	const V02_INDEX = V03_INDEX.replace('"0.3"', '"0.2"');
	const withoutIndex = (seed: Readonly<Record<string, string>>) =>
		Object.fromEntries(Object.entries(seed).filter(([file]) => file !== "okf/index.md"));

	it.effect("an older bundle reports migrate findings with their fix kinds", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			const { current } = yield* validating(engine);
			const version = migrateOf(current, "index.md");
			assert.deepStrictEqual(
				version.map((d) => d.code),
				["okf-version-older"],
			);
			assert.strictEqual(version[0]?.fix, "okf-version");
			const paths = migrateOf(current, "computations/revenue-ytd.md").filter((d) => d.code === "root-relative-path");
			assert.isAbove(paths.length, 0);
			assert.isTrue(paths.every((d) => d.fix === "root-relative-path"));
		}).pipe(Effect.provide(enginePlatform(FIXTURE))),
	);

	it.effect("a Markdown file that links out after the load is reported, not skipped", () =>
		Effect.gen(function* () {
			const seed = { ...mountProject(V02_PROJECT), "/outside/x.md": "# Outside\n" };
			const swap = linkOutOnSecondOpen("/repo/okf/README.md");
			const out = (faults: MemoryFileSystemFaults | undefined) =>
				Effect.gen(function* () {
					swap.arm(yield* FileSystem.FileSystem);
					const engine = yield* migrating();
					const { current } = yield* validating(engine);
					return migrateOf(current, "README.md").map((d) => d.code);
				}).pipe(Effect.provide(enginePlatform(seed, faults === undefined ? {} : { faults })));
			assert.deepStrictEqual(yield* out(swap.faults), ["markdown-links-out"]);
			// Control: nothing swapped, nothing reported.
			assert.deepStrictEqual(yield* out(undefined), []);
		}),
	);

	it.effect("never for a current bundle", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			assert.deepStrictEqual(anyMigrate((yield* validating(engine)).current), []);
		}).pipe(Effect.provide(enginePlatform(mountProject(V03_PROJECT)))),
	);

	it.effect("a root-only link in a current bundle shows as broken-links, never as migrate", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			const { current } = yield* validating(engine);
			assert.deepStrictEqual(anyMigrate(current), []);
			assert.isTrue((current.get("modules/widget.md") ?? []).some((d) => d.code === "broken-links"));
		}).pipe(
			Effect.provide(
				enginePlatform(
					mountProject({
						...V03_PROJECT,
						"okf/modules/widget.md": (V03_PROJECT["okf/modules/widget.md"] as string).replace(
							"# Widget\n\nThe widget package.\n",
							"# Widget\n\nThe widget package. See [revenue](metrics/revenue.md).\n",
						),
					}),
				),
			),
		),
	);

	for (const [label, index] of [
		["an unparsable okf_version", (V03_PROJECT["okf/index.md"] as string).replace('"0.3"', '"x.y"')],
		["a non-string okf_version", "---\nokf_version: [0, 3]\ntitle: Acme\n---\n\n# Acme\n"],
	] as const) {
		it.effect(`${label} reads as current: no migrate entry, but core flags it`, () =>
			Effect.gen(function* () {
				const engine = yield* migrating();
				const { current } = yield* validating(engine);
				assert.deepStrictEqual(anyMigrate(current), []);
				assert.isTrue((current.get("index.md") ?? []).some((d) => d.code === "index-metadata-invalid"));
			}).pipe(Effect.provide(enginePlatform(mountProject({ ...UNDECLARED_PROJECT, "okf/index.md": index })))),
		);
	}

	it.effect("an older bundle with nothing else to fix still shows the version finding", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			const { current } = yield* validating(engine);
			const all = [...current.values()].flat().filter((d) => d.source === "migrate");
			assert.deepStrictEqual(
				all.map((d) => [d.code, d.file, d.fix]),
				[["okf-version-undeclared", "index.md", "okf-version"]],
			);
		}).pipe(
			Effect.provide(
				enginePlatform(
					mountProject(
						Object.fromEntries(
							Object.entries(UNDECLARED_PROJECT).filter(([file]) => file !== "okf/computations/revenue-ytd.md"),
						),
					),
				),
			),
		),
	);

	it.effect("declaring 0.3 in the index.md buffer clears every migrate finding, and removing it brings them back", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			const first = yield* validating(engine);
			const before = anyMigrate(first.current);
			assert.deepStrictEqual(before, ["computations/revenue-ytd.md", "index.md"]);
			const cleared = yield* validating(engine, [opened(INDEX, V03_INDEX)]);
			for (const file of before) {
				const entry = cleared.changed.get(file);
				assert.isDefined(entry, file);
				assert.deepStrictEqual(
					(entry ?? []).filter((d) => d.source === "migrate"),
					[],
				);
			}
			assert.deepStrictEqual(cleared.changed.get("index.md"), []);
			assert.deepStrictEqual(anyMigrate(cleared.current), []);
			const back = yield* validating(engine, [edited(INDEX, V02_INDEX)]);
			assert.deepStrictEqual(anyMigrate(back.current), before);
		}).pipe(Effect.provide(enginePlatform(FIXTURE))),
	);

	/** README reads (the typeless non-concept file) one run of `program` makes over `seed`. */
	const readmeReads = <A, E, R>(seed: typeof V02_PROJECT, program: Effect.Effect<A, E, R>) => {
		const readme = `${ROOT}/README.md`;
		const reads = { count: 0 };
		const count = (file: string) => {
			if (file === readme) reads.count++;
			return undefined;
		};
		// The confined reads (`readConfinedBytes`) open the file.
		const faults: MemoryFileSystemFaults = { readFileString: count, readFile: count, open: count };
		return program.pipe(
			Effect.provide(enginePlatform(mountProject(seed), { faults })),
			Effect.map((value) => ({ value, count: reads.count })),
		);
	};
	const stepped = (migrationTarget?: string) =>
		Effect.gen(function* () {
			const engine = yield* bundleEngine({ config: OkfitConfig.DEFAULTS }, migrationTarget);
			return anyMigrate((yield* validating(engine)).current);
		});

	it.effect("without a migrationTarget, or for a current bundle, a step reads no extra Markdown", () =>
		Effect.gen(function* () {
			const load = yield* readmeReads(V02_PROJECT, Bundle.load({ root: ROOT }).pipe(Effect.flatMap(() => Effect.void)));
			const plain = yield* readmeReads(V02_PROJECT, stepped());
			assert.deepStrictEqual(plain.value, []);
			assert.strictEqual(plain.count, load.count);
			const current = yield* readmeReads(V03_PROJECT, stepped("0.3"));
			assert.deepStrictEqual(current.value, []);
			assert.strictEqual(current.count, load.count);
			// Control: an older bundle with a target does read it again.
			const older = yield* readmeReads(V02_PROJECT, stepped("0.3"));
			assert.isAbove(older.count, load.count);
		}),
	);

	it.effect("a root index that appears or goes changes the version finding's fix, and the diff republishes it", () =>
		Effect.gen(function* () {
			// missing-index off, so the version finding is the only entry on index.md and only its fix differs.
			const engine = yield* bundleEngine({}, "0.3");
			const first = yield* validating(engine);
			assert.strictEqual(migrateOf(first.current, "index.md")[0]?.fix, undefined);
			const withIndex = yield* validating(engine, [opened(INDEX, "# Acme\n")]);
			assert.strictEqual(migrateOf(withIndex.changed, "index.md")[0]?.fix, "okf-version");
			const back = yield* validating(engine, [closed(INDEX)]);
			assert.strictEqual(migrateOf(back.changed, "index.md")[0]?.fix, undefined);
			assert.strictEqual(migrateOf(back.changed, "index.md")[0]?.code, "okf-version-undeclared");
		}).pipe(Effect.provide(enginePlatform(mountProject(withoutIndex(UNDECLARED_PROJECT))))),
	);

	it.effect("a root index symlinked out of the bundle is not read: the version finding has no usable index", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			const { current } = yield* validating(engine);
			assert.deepStrictEqual(
				migrateOf(current, "index.md").map((d) => [d.code, d.fix]),
				[["okf-version-undeclared", undefined]],
			);
		}).pipe(
			Effect.provide(
				enginePlatform({
					...mountProject(withoutIndex(UNDECLARED_PROJECT)),
					"/elsewhere/index.md": '---\nokf_version: "0.2"\n---\n\n# Out\n',
					[INDEX]: MemoryFileSystem.symlink("/elsewhere/index.md"),
				}),
			),
		),
	);

	it.effect("planMigration plans over the editor's buffer, not disk, and honours files and only", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			const fs = yield* FileSystem.FileSystem;
			const disk = yield* fs.readFileString(WIDGET);
			yield* validating(engine);
			yield* validating(engine, [opened(WIDGET, `${disk.trimEnd()}\n\nSee [revenue](metrics/revenue.md).\n`)]);
			const plan = Option.getOrThrow(
				yield* engine.planMigration(ROOT, { files: ["modules/widget.md"], only: ["root-relative-path"], now: NOW }),
			);
			assert.strictEqual(plan.edits.length, 1);
			assert.isTrue(plan.edits[0]?.text.includes("](/metrics/revenue.md)"));
			assert.strictEqual(yield* fs.readFileString(WIDGET), disk);
		}).pipe(Effect.provide(enginePlatform(FIXTURE))),
	);

	it.effect("a root-only link typed into another open buffer after the settle holds the version fix", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			const fs = yield* FileSystem.FileSystem;
			yield* fs.writeFileString(`${ROOT}/modules/notes.md`, "# Notes\n");
			const widget = yield* fs.readFileString(WIDGET);
			const version = { files: ["index.md"], only: ["okf-version" as const], now: NOW };
			yield* validating(engine);
			// Control: nothing root-only anywhere, so the narrowed plan declares the version.
			const before = Option.getOrThrow(yield* engine.planMigration(ROOT, version));
			assert.deepStrictEqual(
				before.edits.map((e) => e.path),
				["index.md"],
			);
			// Two other open buffers gain a root-only link after the step has settled: a concept and a non-concept.
			yield* committing(engine, [opened(WIDGET, `${widget.trimEnd()}\n\nSee [revenue](metrics/revenue.md).\n`)]);
			const concept = Option.getOrThrow(yield* engine.planMigration(ROOT, version));
			assert.deepStrictEqual(concept.edits, []);
			yield* committing(engine, [closed(WIDGET)]);
			yield* committing(engine, [
				opened(`${ROOT}/modules/notes.md`, "# Notes\n\nSee [revenue](metrics/revenue.md).\n"),
			]);
			const plan = Option.getOrThrow(yield* engine.planMigration(ROOT, version));
			assert.deepStrictEqual(plan.edits, []);
			assert.isTrue(plan.refused.some((r) => r.file === "index.md" && r.reason.includes("still resolve only")));
		}).pipe(Effect.provide(enginePlatform(mountProject({ ...V03_PROJECT, "okf/index.md": V02_INDEX })))),
	);

	it.effect("planMigration gives one edit for the root index even when it holds a link", () =>
		Effect.gen(function* () {
			const engine = yield* migrating();
			yield* validating(engine);
			const plan = Option.getOrThrow(yield* engine.planMigration(ROOT, { now: NOW }));
			const forIndex = plan.edits.filter((e) => e.path === "index.md");
			assert.strictEqual(forIndex.length, 1);
			assert.include(forIndex[0]?.text ?? "", "okf_version: '0.3'");
			assert.include(forIndex[0]?.text ?? "", "* [Revenue](metrics/revenue.md)");
		}).pipe(Effect.provide(enginePlatform(FIXTURE))),
	);

	it.effect(
		"a step that follows a buffer declaring 0.3 leaves planMigration None, and a given bundle needs no step first",
		() =>
			Effect.gen(function* () {
				const without = yield* bundleEngine({ config: OkfitConfig.DEFAULTS });
				yield* validating(without);
				assert.isTrue(Option.isNone(yield* without.planMigration(ROOT, { now: NOW })));
				const fresh = yield* migrating();
				assert.isTrue(Option.isSome(yield* fresh.planMigration(ROOT, { now: NOW })));
				yield* validating(fresh);
				assert.isTrue(Option.isSome(yield* fresh.planMigration(ROOT, { now: NOW })));
				yield* validating(fresh, [opened(INDEX, V03_INDEX)]);
				assert.isTrue(Option.isNone(yield* fresh.planMigration(ROOT, { now: NOW })));
			}).pipe(Effect.provide(enginePlatform(FIXTURE))),
	);
});
