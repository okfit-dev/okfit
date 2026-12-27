import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option } from "effect";
import { vi } from "vitest";
import type { SetResolution } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import type { WindowEngine } from "../../src/session/window.js";
import { copyFixtureProject } from "../utils/fixture.js";
import { testPlatform } from "../utils/platform.js";

/** A gate on the window: the next answer of `resolve`, or the next call of `remove`, waits at it. */
interface Gate {
	readonly at: "resolved" | "remove";
	readonly arrived: Deferred.Deferred<void>;
	readonly release: Deferred.Deferred<void>;
}

const rig = vi.hoisted(
	(): {
		gate: Gate | undefined;
		window: WindowEngine | undefined;
		/** Runs once, when the registry next says that a folder's set changed. */
		onSetChanged: Effect.Effect<void> | undefined;
	} => ({ gate: undefined, window: undefined, onSetChanged: undefined }),
);

const gateAt = (at: Gate["at"]): Gate => {
	const gate = { at, arrived: Deferred.makeUnsafe<void>(), release: Deferred.makeUnsafe<void>() };
	rig.gate = gate;
	return gate;
};

/** Waits at the gate when it is set for `at`; it holds one call. */
const pass = (at: Gate["at"]) =>
	Effect.suspend(() => {
		const { gate } = rig;
		if (gate?.at !== at) return Effect.void;
		rig.gate = undefined;
		return Effect.andThen(Deferred.succeed(gate.arrived, undefined), Deferred.await(gate.release));
	});

// The window is the real one: only when its answer reaches the registry, and when a removal reaches it, is the test's.
vi.mock("../../src/session/window.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../../src/session/window.js")>();
	return {
		...original,
		makeWindowEngine: () =>
			Effect.map(original.makeWindowEngine(), (window): WindowEngine => {
				rig.window = window;
				return {
					...window,
					resolve: (...input) => Effect.tap(window.resolve(...input), () => pass("resolved")),
					remove: (...input) => Effect.andThen(pass("remove"), window.remove(...input)),
				};
			}),
	};
});

const platform = testPlatform();

const setup = Effect.gen(function* () {
	const { root } = yield* copyFixtureProject({ okfVersion: "0.3" });
	const config = join(root, ".okfit.toml");
	const alpha = join(root, "okf", "modules", "alpha.md");
	const good = yield* Effect.promise(() => readFile(config, "utf8"));
	const reports: Array<SetResolution> = [];
	const changes: Array<string | undefined> = [];
	const registry = yield* makeSessionRegistry({
		delay: "10 millis",
		maxWait: "10 seconds",
		onRevalidate: () => Effect.void,
		onDispose: () => Effect.void,
		onResolve: (_folder, resolution) => Effect.sync(() => void reports.push(resolution)),
		onSetChanged: () =>
			Effect.suspend(() => {
				const run = rig.onSetChanged ?? Effect.void;
				rig.onSetChanged = undefined;
				return run;
			}),
		onEntryChanged: (handle) => Effect.sync(() => void changes.push(handle.entry.config.lint?.broken_links)),
	});
	yield* registry.setFolders([root]);
	yield* registry.sessionFor(alpha);
	const write = (text: string) => Effect.promise(() => writeFile(config, text, "utf8"));
	/** The `broken_links` severity the root is served with now. */
	const served = Effect.map(registry.sessions, ([handle]) => handle?.entry.config.lint?.broken_links);
	return { root, config, alpha, good, registry, reports, changes, write, served };
});

const OFF = '\nbroken_links = "off"\n';

/** The `broken_links` severity of a resolution's own bundle. */
const severityOf = (resolution: SetResolution | undefined) =>
	resolution?._tag === "Resolved" ? Option.getOrThrow(resolution.set.own).config.lint?.broken_links : "failed";

describe("a resolution older than a config change (#634)", () => {
	it.effect("does not replace what the change resolved to", () =>
		Effect.gen(function* () {
			const { root, config, good, registry, reports, changes, write, served } = yield* setup;
			const gate = gateAt("resolved");
			const older = yield* Effect.forkChild(registry.refreshFolder(root), { startImmediately: true });
			yield* Deferred.await(gate.arrived);
			yield* write(good + OFF);
			yield* registry.configChanged([config]);
			assert.strictEqual(yield* served, "off", "control: the change is served");

			yield* Deferred.succeed(gate.release, undefined);
			const { resolution } = yield* Fiber.join(older);
			assert.strictEqual(yield* served, "off");
			assert.deepStrictEqual(changes, ["off"], "one change of the entry, and none back");
			assert.strictEqual(severityOf(reports.at(-1)), "off", "the last report is of the newer set");
			assert.strictEqual(severityOf(resolution), "off", "the caller is answered with what is in force");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("installs its session from what the change resolved to", () =>
		Effect.gen(function* () {
			const { root, config, alpha, good, registry, write, served } = yield* setup;
			yield* registry.setFolders([]);
			yield* registry.setFolders([root]);
			const gate = gateAt("resolved");
			const opening = yield* Effect.forkChild(registry.sessionFor(alpha), { startImmediately: true });
			yield* Deferred.await(gate.arrived);
			yield* write(good + OFF);
			yield* registry.configChanged([config]);
			yield* Deferred.succeed(gate.release, undefined);
			assert.isTrue(Option.isSome(yield* Fiber.join(opening)));
			assert.strictEqual(yield* served, "off");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});

describe("the resolution that the revalidates of one event share (#624)", () => {
	it.effect("is never one that was asked for before the event", () =>
		Effect.gen(function* () {
			const { root, good, registry, reports, write, served } = yield* setup;
			const [handle] = yield* registry.sessions;
			if (handle === undefined) return assert.fail("control: the bundle is served");
			const severity = Effect.map(registry.refreshRoot(handle), (found) =>
				severityOf(Option.getOrUndefined(found)?.resolution),
			);
			yield* registry.newEvent;
			const gate = gateAt("resolved");
			const older = yield* Effect.forkChild(registry.refreshRoot(handle), { startImmediately: true });
			yield* Deferred.await(gate.arrived);
			// The older revalidate has read the config when it changes, and its answer is recorded after the event begins.
			yield* write(good + OFF);
			yield* registry.newEvent;
			const newer = yield* Effect.forkChild(severity, { startImmediately: true });
			yield* Deferred.succeed(gate.release, undefined);
			assert.notStrictEqual(
				severityOf(Option.getOrUndefined(yield* Fiber.join(older))?.resolution),
				"off",
				"control: the older one read the config as it was",
			);
			assert.strictEqual(yield* Fiber.join(newer), "off");
			assert.strictEqual(yield* served, "off");
			assert.deepStrictEqual(yield* registry.outdated, []);

			const before = reports.length;
			assert.strictEqual(yield* severity, "off");
			assert.strictEqual(reports.length, before, "the next revalidate of the event resolves nothing");
			yield* registry.refreshFolder(root);
			assert.strictEqual(reports.length, before + 1, "control: a resolution is reported");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("is not the answer of a config event that did not read the folder", () =>
		Effect.gen(function* () {
			const { root, config, good, registry, write } = yield* setup;
			yield* registry.newEvent;
			yield* registry.configChanged([config]);
			assert.deepStrictEqual(yield* registry.outdated, [root], "the text of the file is the one on record");
			yield* write(good + OFF);
			yield* registry.configChanged([config]);
			assert.deepStrictEqual(yield* registry.outdated, []);
			yield* registry.newEvent;
			yield* write("[lint\nbroken = ");
			yield* registry.configChanged([config]);
			assert.deepStrictEqual(yield* registry.outdated, [], "the text was read, and refused");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});

describe("a folder removed and added again while it is resolved (#635)", () => {
	/** Whether the window and the registry agree on `root`. */
	const agreed = (root: string, registry: { readonly folders: Effect.Effect<ReadonlyArray<string>> }) =>
		Effect.gen(function* () {
			const inWindow = Option.isSome(yield* (rig.window as WindowEngine).folder(root));
			return [(yield* registry.folders).includes(root), inWindow];
		});

	it.effect("stays in the window when the removal the first resolution asks for comes last", () =>
		Effect.gen(function* () {
			const { root, registry, alpha } = yield* setup;
			const resolved = gateAt("resolved");
			const first = yield* Effect.forkChild(registry.refreshFolder(root), { startImmediately: true });
			yield* Deferred.await(resolved.arrived);
			yield* registry.removeFolders([root]);
			assert.deepStrictEqual(yield* agreed(root, registry), [false, false], "control: the folder is gone from both");
			// The first resolution finds its folder gone, and is held on its way to take it out of the window.
			const removal = gateAt("remove");
			yield* Deferred.succeed(resolved.release, undefined);
			yield* Deferred.await(removal.arrived);
			yield* registry.addFolders([root]);
			assert.isTrue(Option.isSome(yield* registry.sessionFor(alpha)));
			yield* Deferred.succeed(removal.release, undefined);
			yield* Fiber.join(first);
			assert.deepStrictEqual(yield* agreed(root, registry), [true, true]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("is resolved again when only the first resolution ends after it came back", () =>
		Effect.gen(function* () {
			const { root, registry, reports } = yield* setup;
			const resolved = gateAt("resolved");
			const first = yield* Effect.forkChild(registry.refreshFolder(root), { startImmediately: true });
			yield* Deferred.await(resolved.arrived);
			yield* registry.removeFolders([root]);
			yield* registry.addFolders([root]);
			reports.length = 0;
			yield* Deferred.succeed(resolved.release, undefined);
			yield* Fiber.join(first);
			// The window forgot the folder after the first resolution put it there: what is recorded is a resolution it holds.
			assert.strictEqual(reports.length, 1, "control: the folder was recorded");
			assert.deepStrictEqual(yield* agreed(root, registry), [true, true]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a config event installs nothing for a folder that is removed while the event is recorded", () =>
		Effect.gen(function* () {
			const { root, config, registry, reports, good, write } = yield* setup;
			yield* write("[lint\nbroken = ");
			yield* registry.removeFolders([root]);
			yield* registry.addFolders([root]);
			yield* registry.refreshFolder(root);
			assert.deepStrictEqual(
				yield* registry.failed,
				[root],
				"control: the folder failed, so a fixed config recovers it",
			);
			yield* write(good);
			reports.length = 0;
			// The folder recovers, and is removed after its set is recorded and before its bundles are served again.
			rig.onSetChanged = registry.removeFolders([root]);
			yield* registry.configChanged([config]);
			assert.strictEqual(reports.length, 1, "control: the event recorded the folder");
			assert.deepStrictEqual(yield* registry.sessions, []);
			assert.deepStrictEqual(yield* agreed(root, registry), [false, false]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});
