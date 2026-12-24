import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { OkfitConfig } from "@okfit/core";
import type { FolderState } from "@okfit/engine";
import { Deferred, Effect, Fiber, Option, Scheduler } from "effect";
import { vi } from "vitest";
import type { RootOutcome } from "../../src/session/window.js";
import { makeWindowEngine } from "../../src/session/window.js";
import { fullRefreshFlags, seen } from "../utils/engineEvents.js";
import { testPlatformOutsideRepository } from "../utils/platform.js";
import { copyMountedSet } from "../utils/sets.js";
import { NOW, platformWithHeldRead, validatedOf } from "../utils/windowEngine.js";

// The engine records the events it is dispatched: no built-in check is opaque, so the window's refresh request is read at the
// event it dispatches, not at a check it reruns.
vi.mock("@okfit/engine", async (importOriginal) =>
	(await import("../utils/engineEvents.js")).recordingEngine(await importOriginal<typeof import("@okfit/engine")>()),
);

const platform = testPlatformOutsideRepository();

const CONFIG = ".config/okfit.toml";
/** A TOML syntax error on line index 2. */
const BROKEN = '[bundle]\npath = "okf"\nbroken = = 1\n';

const read = (file: string) => Effect.promise(() => readFile(file, "utf8"));
const write = (file: string, text: string) => Effect.promise(() => writeFile(file, text));

/** The state of a folder that must be `Resolved`; anything else fails the test. */
const resolvedOf = (state: FolderState) => {
	if (state._tag !== "Resolved") return assert.fail(`expected Resolved, got Failed with ${state.error._tag}`);
	return state;
};

/** The reference findings of the fixture's `api` endpoint under its own config's `[references.*]`. */
const GOOD_REFERENCES = ["reference-missing", "reference-missing", "reference-not-mounted"];

/** The reference finding codes of `endpoints/orders.md` in a validated outcome. */
const referenceCodes = (outcome: RootOutcome): ReadonlyArray<string> =>
	outcome._tag === "Validated"
		? (outcome.current.get("endpoints/orders.md") ?? [])
				.map((diagnostic) => diagnostic.code)
				.filter((code) => code.startsWith("reference-"))
		: [];

describe("WindowEngine", () => {
	it.effect("a folder whose project config breaks after it resolved stays Resolved, and the file is rejected", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const file = join(root, CONFIG);
			const window = yield* makeWindowEngine();
			const first = yield* window.resolve(root);
			resolvedOf(first.state);
			// The fixture's own `broken` bundle has a config that never parsed: rejected from the start, and never served as a diagnostic.
			assert.deepStrictEqual(first.rejected, [join(root, "mounts/notes/broken/okfit.toml")]);
			assert.deepStrictEqual(yield* window.rejections(), []);

			yield* write(file, BROKEN);
			const second = yield* window.resolve(root);
			// The very state object stays in force, with the set it had.
			assert.strictEqual(resolvedOf(second.state), resolvedOf(first.state));
			assert.deepStrictEqual(second.rejected, [file]);
			const rejections = yield* window.rejections();
			assert.strictEqual(rejections.length, 1);
			assert.strictEqual(rejections[0]?.code, "config-invalid");
			assert.strictEqual(rejections[0]?.severity, "error");
			assert.strictEqual(rejections[0]?.file, file);
			assert.strictEqual(rejections[0]?.range?.line, 2);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("fixing the file accepts it and clears the rejection", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const file = join(root, CONFIG);
			const good = yield* read(file);
			const window = yield* makeWindowEngine();
			yield* window.resolve(root);
			yield* write(file, BROKEN);
			yield* window.resolve(root);
			// Non-vacuity: the rejection is on record before the fix.
			assert.strictEqual((yield* window.rejections()).length, 1);

			yield* write(file, `${good}\n# fixed\n`);
			const fixed = yield* window.resolve(root);
			resolvedOf(fixed.state);
			assert.deepStrictEqual(fixed.accepted, [file]);
			assert.deepStrictEqual(fixed.rejected, []);
			assert.deepStrictEqual(yield* window.rejections(), []);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a folder that was never good is Failed with a site", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const file = join(root, CONFIG);
			yield* write(file, BROKEN);
			const window = yield* makeWindowEngine();
			const answer = yield* window.resolve(root);
			assert.strictEqual(answer.state._tag, "Failed");
			if (answer.state._tag !== "Failed") return;
			assert.strictEqual(answer.state.error._tag, "ConfigMalformedError");
			const { site } = answer.state;
			assert.strictEqual(site.phase, "project-config");
			assert.deepStrictEqual(site.path, Option.some(file));
			assert.strictEqual(Option.getOrThrow(site.range).line, 2);
			// The window reads the same state back, and it is Failed too.
			assert.strictEqual(Option.getOrThrow(yield* window.folder(root)), answer.state);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	describe("a refresh request", () => {
		it.effect("is taken by the root's next full revalidate, and not by an edit one", () =>
			Effect.gen(function* () {
				const { root } = yield* copyMountedSet();
				const okf = join(root, "okf");
				const window = yield* makeWindowEngine();
				yield* window.resolve(root);
				yield* window.revalidate(okf, "full", NOW);
				yield* window.session(okf, OkfitConfig.DEFAULTS).requestRefresh();
				const mark = seen.length;
				yield* window.revalidate(okf, "edit", NOW);
				// The edit revalidate is dispatched, and it leaves the request alone.
				assert.isAbove(seen.length, mark);
				assert.isFalse(seen.slice(mark).some((event) => event.refresh));
				const afterEdit = seen.length;
				yield* window.revalidate(okf, "full", NOW);
				// Control: the full revalidate is the one event that carries the request.
				assert.deepStrictEqual(fullRefreshFlags(afterEdit), [true]);
				const afterFull = seen.length;
				yield* window.revalidate(okf, "full", NOW);
				assert.deepStrictEqual(fullRefreshFlags(afterFull), [false]);
			}).pipe(Effect.scoped, Effect.provide(platform)),
		);

		it.effect("is forgotten when its root leaves the window, so a root that comes back is not refreshed", () =>
			Effect.gen(function* () {
				const { root } = yield* copyMountedSet();
				const okf = join(root, "okf");
				const window = yield* makeWindowEngine();
				yield* window.resolve(root);
				yield* window.revalidate(okf, "full", NOW);
				yield* window.session(okf, OkfitConfig.DEFAULTS).requestRefresh();
				yield* window.remove(root);
				yield* window.resolve(root);
				const mark = seen.length;
				yield* window.revalidate(okf, "full", NOW);
				assert.deepStrictEqual(fullRefreshFlags(mark), [false]);
			}).pipe(Effect.scoped, Effect.provide(platform)),
		);
	});

	it.effect("revalidate on the edit tier after change() reports only the changed file", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const okf = join(root, "okf");
			const churn = join(okf, "metrics/churn.md");
			const window = yield* makeWindowEngine();
			yield* window.resolve(root);
			const full = yield* window.revalidate(okf, "full", NOW);
			assert.strictEqual(full._tag, "Validated");
			if (full._tag !== "Validated") return;
			// Non-vacuity: the concept has a finding (its link is broken) before the edit, among files that have others.
			assert.isTrue(full.current.get("metrics/churn.md")?.some((diagnostic) => diagnostic.code === "broken-links"));

			const session = window.session(okf, OkfitConfig.DEFAULTS);
			const text = yield* read(churn);
			yield* session.open(churn, text, 1);
			yield* session.change(churn, text.replace("[`metrics/does-not-exist.md`](does-not-exist.md)", "churn"), 2);
			const edited = yield* window.revalidate(okf, "edit", NOW);
			assert.strictEqual(edited._tag, "Validated");
			if (edited._tag !== "Validated") return;
			assert.deepStrictEqual([...edited.changed.keys()], ["metrics/churn.md"]);
			// The link is fixed; the concept is still stale, so its set is the one finding.
			assert.deepStrictEqual(
				edited.changed.get("metrics/churn.md")?.map((diagnostic) => diagnostic.code),
				["stale"],
			);
			assert.deepStrictEqual(
				edited.current.get("metrics/churn.md")?.map((diagnostic) => diagnostic.code),
				["stale"],
			);
			// The session answers from the same last validation.
			assert.strictEqual(Option.getOrThrow(yield* session.bundle()), edited.bundle);

			yield* session.close(churn);
			const closed = yield* window.revalidate(okf, "edit", NOW);
			assert.strictEqual(closed._tag, "Validated");
			if (closed._tag !== "Validated") return;
			assert.deepStrictEqual([...closed.changed.keys()], ["metrics/churn.md"]);
			// The buffer is gone, so the file on disk (with its broken link) is read again.
			assert.isTrue(closed.changed.get("metrics/churn.md")?.some((diagnostic) => diagnostic.code === "broken-links"));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a root that vanished from disk after it was validated answers Failed and keeps its last result", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const okf = join(root, "okf");
			const window = yield* makeWindowEngine();
			yield* window.resolve(root);
			const session = window.session(okf, OkfitConfig.DEFAULTS);
			const validated = validatedOf(yield* window.revalidate(okf, "full", NOW));

			yield* Effect.promise(() => rm(okf, { recursive: true }));
			const failed = yield* window.revalidate(okf, "full", NOW);
			assert.strictEqual(failed._tag, "Failed");
			if (failed._tag !== "Failed") return;
			assert.strictEqual(failed.error._tag, "BundleRootNotFoundError");
			// A validation that could not finish leaves the last good one as it was.
			assert.strictEqual(Option.getOrThrow(yield* session.bundle()), validated.bundle);
			assert.isTrue(Option.isSome(yield* session.graph()));
			assert.isTrue(Option.isSome(yield* session.signals()));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("graph() and signals() are None before a validation, and answer the last one after it", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const okf = join(root, "okf");
			const window = yield* makeWindowEngine();
			yield* window.resolve(root);
			const session = window.session(okf, OkfitConfig.DEFAULTS);
			// Resolving the folder validates nothing: there is no bundle yet, so nothing to read a graph or signals from.
			assert.isTrue(Option.isNone(yield* session.bundle()));
			assert.isTrue(Option.isNone(yield* session.graph()));
			assert.isTrue(Option.isNone(yield* session.signals()));

			validatedOf(yield* window.revalidate(okf, "full", NOW));
			assert.isTrue(Option.isSome(yield* session.graph()));
			const signals = Option.getOrThrow(yield* session.signals());
			// Keyed by concept id, and one per concept the bundle loaded.
			assert.isDefined(signals.get("metrics/churn"));
			assert.isDefined(signals.get("metrics/revenue"));
			assert.isUndefined(signals.get("metrics/does-not-exist"));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a held root that is absent on disk answers Unknown, and has no session state or migration plan", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			// `ghost` is declared by the `knowledge` checkout and not there on disk: the folder resolves, the bundle is absent.
			const ghost = join(root, "mounts/knowledge/ghost");
			const window = yield* makeWindowEngine();
			resolvedOf((yield* window.resolve(root)).state);
			assert.deepStrictEqual(yield* window.revalidate(ghost, "full", NOW), { _tag: "Unknown" });
			const session = window.session(ghost, OkfitConfig.DEFAULTS);
			assert.isTrue(Option.isNone(yield* session.bundle()));
			assert.isTrue(Option.isNone(yield* session.graph()));
			assert.isTrue(Option.isNone(yield* session.signals()));
			assert.isTrue(Option.isNone(yield* session.planMigration({ now: NOW })));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("planMigration plans over the open buffers, and answers None for a bundle that reads as 0.3", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const okf = join(root, "okf");
			const index = join(okf, "index.md");
			const window = yield* makeWindowEngine();
			yield* window.resolve(root);
			const session = window.session(okf, OkfitConfig.DEFAULTS);

			// The fixture declares no `okf_version`, so it reads as older than 0.3 and has fixes to plan. Nothing is written.
			const before = yield* read(index);
			const plan = Option.getOrThrow(yield* session.planMigration({ now: NOW }));
			assert.isTrue(plan.edits.some((edit) => edit.fixes.includes("okf-version")));
			assert.strictEqual(yield* read(index), before);
			// `only` narrows the plan to one kind of fix.
			const only = Option.getOrThrow(yield* session.planMigration({ now: NOW, only: ["okf-version"] }));
			assert.isTrue(only.edits.every((edit) => edit.fixes.every((fix) => fix === "okf-version")));

			// The plan reads the open buffer, not the file: a buffer that declares 0.3 makes the bundle current.
			yield* session.open(index, `---\nokf_version: "0.3"\n---\n\n${before}`, 1);
			assert.isTrue(Option.isNone(yield* session.planMigration({ now: NOW })));
			// And closing it reads the file on disk again.
			yield* session.close(index);
			assert.isTrue(Option.isSome(yield* session.planMigration({ now: NOW })));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a mounted bundle whose own config is rejected keeps validating by its last good config", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const api = join(root, "mounts/notes/api");
			const file = join(api, "okfit.toml");
			const window = yield* makeWindowEngine();
			yield* window.resolve(root);
			const before = yield* window.revalidate(api, "full", NOW);
			assert.strictEqual(before._tag, "Validated");
			assert.deepStrictEqual(yield* window.rejections(), []);
			// What `api`'s own config declares (`[references.*]`) decides these: under defaults they would be undeclared.
			assert.deepStrictEqual(referenceCodes(before), GOOD_REFERENCES);

			yield* write(file, "[bundle\nname = = 1\n");
			const changed = yield* window.configChanged([file], []);
			assert.deepStrictEqual(changed.rejected, [file]);
			const after = yield* window.revalidate(api, "full", NOW);
			assert.strictEqual(after._tag, "Validated");
			// Still validated by the last good config, not by defaults.
			assert.deepStrictEqual(referenceCodes(after), GOOD_REFERENCES);
			const rejections = yield* window.rejections();
			assert.strictEqual(rejections.length, 1);
			assert.strictEqual(rejections[0]?.code, "bundle-config-invalid");
			assert.strictEqual(rejections[0]?.file, file);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("revalidate of a root the engine does not hold is Unknown", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const window = yield* makeWindowEngine();
			assert.deepStrictEqual(yield* window.revalidate(join(root, "okf"), "full", NOW), { _tag: "Unknown" });
			yield* window.resolve(root);
			assert.deepStrictEqual(yield* window.revalidate(join(root, "elsewhere"), "full", NOW), { _tag: "Unknown" });
			assert.strictEqual((yield* window.revalidate(join(root, "okf"), "full", NOW))._tag, "Validated");
			yield* window.remove(root);
			assert.isTrue(Option.isNone(yield* window.folder(root)));
			assert.deepStrictEqual(yield* window.revalidate(join(root, "okf"), "full", NOW), { _tag: "Unknown" });
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect(
		"configChanged answers the folders that resolved to a new state, and a vanished file goes down the removed path",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyMountedSet();
				const file = join(root, CONFIG);
				const good = yield* read(file);
				const window = yield* makeWindowEngine();
				const first = resolvedOf((yield* window.resolve(root)).state);
				assert.notStrictEqual(first.resolved.config.lint?.broken_links, "off");

				yield* write(file, `${good}\n[lint]\nbroken_links = "off"\n`);
				const changed = yield* window.configChanged([file], []);
				assert.deepStrictEqual([...changed.folders.keys()], [root]);
				assert.deepStrictEqual(changed.accepted, [file]);
				assert.deepStrictEqual(changed.rejected, []);
				const edited = resolvedOf(Option.getOrThrow(Option.fromNullishOr(changed.folders.get(root))));
				assert.strictEqual(edited.resolved.config.lint?.broken_links, "off");
				assert.strictEqual(resolvedOf(Option.getOrThrow(yield* window.folder(root))), edited);

				// The same text again moves nothing: no folder resolves to a new state.
				const same = yield* window.configChanged([file], []);
				assert.strictEqual(same.folders.size, 0);
				assert.deepStrictEqual(same.accepted, []);

				// A vanished project config leaves the record: the folder falls back to defaults, with no checkouts.
				yield* Effect.promise(() => rm(file));
				const gone = yield* window.configChanged([], [file]);
				assert.deepStrictEqual([...gone.folders.keys()], [root]);
				const fallback = resolvedOf(Option.getOrThrow(Option.fromNullishOr(gone.folders.get(root))));
				assert.isTrue(Option.isNone(fallback.resolved.discovered));
				assert.notStrictEqual(fallback.resolved.config.lint?.broken_links, "off");
				assert.deepStrictEqual(fallback.set.checkouts, []);
				assert.deepStrictEqual(yield* window.rejections(), []);
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	// The permit itself cannot be observed from outside: what this pins is the answer. The resolve returns the state its
	// own event made even though a remove is queued behind it, and the remove then completes and leaves nothing.
	it.effect(
		"a resolve answers its own event's state when a remove is queued behind it, and the remove then completes",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyMountedSet();
				const gate = MemoryFileSystem.gate({ path: join(root, CONFIG), times: 1 });
				yield* Effect.gen(function* () {
					const window = yield* makeWindowEngine();
					const resolving = yield* Effect.forkChild(window.resolve(root), { startImmediately: true });
					yield* Deferred.await(gate.arrived);
					const removing = yield* Effect.forkChild(window.remove(root), { startImmediately: true });
					yield* Effect.yieldNow;
					// Non-vacuity: both are in flight, the resolve held at its config read.
					assert.isUndefined(resolving.pollUnsafe());
					assert.isUndefined(removing.pollUnsafe());

					yield* Deferred.succeed(gate.release, undefined);
					// The resolve answers the state its own event made, whatever follows; it does not die.
					resolvedOf((yield* Fiber.join(resolving)).state);
					yield* Fiber.join(removing);
					assert.isTrue(Option.isNone(yield* window.folder(root)));
				}).pipe(Effect.provide(platformWithHeldRead(gate)), Effect.provideService(Scheduler.MaxOpsBeforeYield, 1));
			}).pipe(Effect.scoped),
	);

	it.effect("a resolve interrupted while it reads the config ends at once and applies nothing", () =>
		Effect.gen(function* () {
			const { root } = yield* copyMountedSet();
			const gate = MemoryFileSystem.gate({ path: join(root, CONFIG), times: 1 });
			yield* Effect.gen(function* () {
				const window = yield* makeWindowEngine();
				const resolving = yield* Effect.forkChild(window.resolve(root), { startImmediately: true });
				// The resolution is part-way once its config read is held at the gate.
				yield* Deferred.await(gate.arrived);
				assert.isTrue(Option.isNone(yield* window.folder(root)));
				// The read is still held at the gate: the interrupt does not wait for it.
				yield* Fiber.interrupt(resolving);
				assert.isTrue(Option.isNone(yield* window.folder(root)));

				yield* Deferred.succeed(gate.release, undefined);
				resolvedOf((yield* window.resolve(root)).state);
			}).pipe(Effect.provide(platformWithHeldRead(gate)));
		}).pipe(Effect.scoped),
	);

	for (const [name, wrap] of [
		["", <A>(effect: Effect.Effect<A>) => effect],
		[" by a fiber that cannot be interrupted", <A>(effect: Effect.Effect<A>) => Effect.uninterruptible(effect)],
	] as const) {
		it.effect(
			`an operation that waits for its turn${name} ends at once when it is interrupted, having done nothing`,
			() =>
				Effect.gen(function* () {
					const { root } = yield* copyMountedSet();
					const { root: other } = yield* copyMountedSet();
					const gate = MemoryFileSystem.gate({ path: join(root, CONFIG), times: 1 });
					yield* Effect.gen(function* () {
						const window = yield* makeWindowEngine();
						const holding = yield* Effect.forkChild(window.resolve(root), { startImmediately: true });
						yield* Deferred.await(gate.arrived);
						const waiting = yield* Effect.forkChild(wrap(window.resolve(other)), { startImmediately: true });
						yield* Effect.yieldNow;
						assert.isUndefined(waiting.pollUnsafe(), "control: it waits behind the first");
						// The first one's read is still held, and the clock does not move.
						yield* Fiber.interrupt(waiting);
						assert.isTrue(Option.isNone(yield* window.folder(other)));

						yield* Deferred.succeed(gate.release, undefined);
						resolvedOf((yield* Fiber.join(holding)).state);
						// The turn was not lost with it.
						resolvedOf((yield* window.resolve(other)).state);
					}).pipe(Effect.provide(platformWithHeldRead(gate)), Effect.provideService(Scheduler.MaxOpsBeforeYield, 1));
				}).pipe(Effect.scoped),
		);
	}
});
