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
