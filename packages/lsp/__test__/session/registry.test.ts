import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { DateTime, Deferred, Effect, Fiber, Layer, Logger, Option, PlatformError, Scheduler } from "effect";
import type { SessionHandle } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { addSetTables, copyFixtureProject, linkBundleOutOfCheckout } from "../utils/fixture.js";
import { testPlatform } from "../utils/platform.js";
import { platformWithHeldRead, validatedOf } from "../utils/windowEngine.js";

interface CapturedLog {
	readonly level: string;
	readonly message: ReadonlyArray<unknown>;
}

const platform = testPlatform();
const BROKEN_CONFIG = "[lint\nbroken = ";
const OTHER_BROKEN_CONFIG = "[lint]\nstatus_missing = 42\n";
const FIXED_CONFIG = '[lint]\ngenerated_at_drift = "off"\n';
const make = () =>
	makeSessionRegistry({
		delay: "10 millis",
		maxWait: "10 seconds",
		onRevalidate: () => Effect.void,
		onDispose: () => Effect.void,
	});

describe("SessionRegistry", () => {
	it.effect("a document under the folder's bundle root gets a session whose root is the bundle root", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const registry = yield* make();
			yield* registry.setFolders([root]);
			const handle = yield* registry.sessionFor(join(root, "okf", "modules", "alpha.md"));
			assert.isTrue(Option.isSome(handle));
			assert.strictEqual(Option.getOrThrow(handle).bundleRoot, join(root, "okf"));
			assert.strictEqual(Option.getOrThrow(handle).session.root, join(root, "okf"));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect(
		"a document in the folder but outside the bundle root gets none; a document under it gets some (control)",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject();
				const registry = yield* make();
				yield* registry.setFolders([root]);
				assert.isTrue(Option.isNone(yield* registry.sessionFor(join(root, "README.md"))));
				assert.isTrue(Option.isSome(yield* registry.sessionFor(join(root, "okf", "index.md"))));
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a document outside every folder gets none, and adding its folder later makes it some", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const registry = yield* make();
			const file = join(root, "okf", "modules", "alpha.md");
			assert.isTrue(Option.isNone(yield* registry.sessionFor(file)));
			yield* registry.addFolders([root]);
			assert.isTrue(Option.isSome(yield* registry.sessionFor(file)));
			yield* registry.removeFolders([root]);
			assert.isTrue(Option.isNone(yield* registry.sessionFor(file)));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("the same folder yields the same session object across calls", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const registry = yield* make();
			yield* registry.setFolders([root]);
			const a = Option.getOrThrow(yield* registry.sessionFor(join(root, "okf", "modules", "alpha.md")));
			const b = Option.getOrThrow(yield* registry.sessionFor(join(root, "okf", "modules", "beta.md")));
			assert.strictEqual(a.session, b.session);
			assert.strictEqual((yield* registry.sessions).length, 1);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect(
		"a folder whose config is malformed yields none; once fixed, the next lookup resolves the set afresh and recovers",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject();
				yield* Effect.promise(() => writeFile(join(root, ".okfit.toml"), BROKEN_CONFIG, "utf8"));
				const registry = yield* make();
				yield* registry.setFolders([root]);
				const file = join(root, "okf", "modules", "alpha.md");
				assert.isTrue(Option.isNone(yield* registry.sessionFor(file)));
				yield* Effect.promise(() => writeFile(join(root, ".okfit.toml"), FIXED_CONFIG, "utf8"));
				assert.isTrue(Option.isSome(yield* registry.sessionFor(file)));
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	// A failure to build the set is placed on the project config, whatever its path is: that can be a directory, or a file of
	// a bundle outside the folder. The message names the path.
	for (const [name, method, at, placed, message] of [
		[
			"local file",
			"exists",
			".okfit.local.toml",
			".okfit.local.toml",
			"reading the local config file failed: PermissionDenied: FileSystem.exists (<root>/.okfit.local.toml)",
		],
		[
			"project file",
			"readFileString",
			".okfit.toml",
			".okfit.toml",
			'reading the project config failed: Failed to read config file at "<root>/.okfit.toml"',
		],
		[
			"project directory",
			"realPath",
			"",
			".okfit.toml",
			"building the bundle set failed: PermissionDenied: FileSystem.realPath (<root>)",
		],
	] as const) {
		it.effect(`a folder whose ${name} cannot be read fails on ${placed}, and says which phase failed`, () => {
			let refused = "";
			const refusing = Layer.provideMerge(
				MemoryFileSystem.layerFaulty({
					[method]: (path: string) =>
						path === refused
							? Effect.fail(
									PlatformError.systemError({
										_tag: "PermissionDenied",
										module: "FileSystem",
										method,
										pathOrDescriptor: path,
									}),
								)
							: undefined,
				}),
				platform,
			);
			return Effect.gen(function* () {
				const { root } = yield* copyFixtureProject();
				refused = join(root, at);
				const registry = yield* make();
				yield* registry.setFolders([root]);
				const file = join(root, "okf", "modules", "alpha.md");
				const { resolution } = yield* registry.sessionFor(file, { resolve: true });
				if (resolution?._tag !== "Failed") return assert.fail("expected a failed resolution");
				assert.deepStrictEqual(resolution.configPath, Option.some(join(root, placed)));
				assert.isTrue(Option.isNone(resolution.range));
				assert.strictEqual(resolution.message.replaceAll(root, "<root>"), message);
			}).pipe(Effect.scoped, Effect.provide(refusing));
		});
	}

	it.effect("a live root whose config stops loading stays served; once fixed, the rejection clears", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const configPath = join(root, ".okfit.toml");
			const disposed: Array<string> = [];
			const rejected: Array<ReadonlyArray<string>> = [];
			const registry = yield* makeSessionRegistry({
				delay: "10 millis",
				maxWait: "10 seconds",
				onRevalidate: () => Effect.void,
				onDispose: (oldHandle) => Effect.sync(() => void disposed.push(oldHandle.bundleRoot)),
				onResolve: (_folder, _resolution, rejections) =>
					Effect.sync(() => void rejected.push(rejections.map((rejection) => rejection.file))),
			});
			yield* registry.setFolders([root]);
			const file = join(root, "okf", "modules", "alpha.md");
			const before = Option.getOrThrow(yield* registry.sessionFor(file));
			yield* Effect.promise(() => writeFile(configPath, BROKEN_CONFIG, "utf8"));
			yield* registry.configChanged([configPath]);
			// The last good config keeps serving: the same root, nothing disposed, and the rejection is on record.
			assert.strictEqual(Option.getOrThrow(yield* registry.sessionFor(file)).session.root, before.bundleRoot);
			assert.strictEqual((yield* registry.sessions).length, 1);
			assert.deepStrictEqual(disposed, []);
			assert.deepStrictEqual(rejected.at(-1), [configPath]);
			yield* Effect.promise(() => writeFile(configPath, FIXED_CONFIG, "utf8"));
			yield* registry.configChanged([configPath]);
			assert.isTrue(Option.isSome(yield* registry.sessionFor(file)));
			assert.deepStrictEqual(rejected.at(-1), []);
			assert.deepStrictEqual(disposed, []);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("an entry change installs a fresh handle and runs onEntryChanged, not onDispose", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const configPath = join(root, ".okfit.toml");
			const disposed: Array<string> = [];
			const changed: Array<SessionHandle> = [];
			const registry = yield* makeSessionRegistry({
				delay: "10 millis",
				maxWait: "10 seconds",
				onRevalidate: () => Effect.void,
				onDispose: (oldHandle) => Effect.sync(() => void disposed.push(oldHandle.bundleRoot)),
				onEntryChanged: (handle) => Effect.sync(() => void changed.push(handle)),
			});
			yield* registry.setFolders([root]);
			const file = join(root, "okf", "modules", "alpha.md");
			const before = Option.getOrThrow(yield* registry.sessionFor(file));
			yield* Effect.promise(() => writeFile(configPath, FIXED_CONFIG, "utf8"));
			yield* registry.configChanged([configPath]);
			const after = Option.getOrThrow(yield* registry.sessionFor(file));
			assert.deepStrictEqual(disposed, []);
			assert.strictEqual(changed.length, 1);
			assert.strictEqual(changed[0], after);
			assert.notStrictEqual(after, before);
			assert.strictEqual(after.scheduler, before.scheduler);
			assert.strictEqual(after.bundleRoot, before.bundleRoot);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("every session, one whose entry changed included, is validated with the migration target (#489)", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const configPath = join(root, ".okfit.toml");
			const registry = yield* make();
			yield* registry.setFolders([root]);
			const file = join(root, "okf", "modules", "alpha.md");
			const versionFinding = (handle: SessionHandle) =>
				Effect.gen(function* () {
					const now = yield* DateTime.now;
					const { current } = validatedOf(yield* handle.session.revalidate({ now, tier: "full" }));
					return (current.get("index.md") ?? []).some((entry) => entry.code === "okf-version-older");
				});
			assert.isTrue(yield* versionFinding(Option.getOrThrow(yield* registry.sessionFor(file))));
			yield* Effect.promise(() => writeFile(configPath, FIXED_CONFIG, "utf8"));
			yield* registry.configChanged([configPath]);
			assert.isTrue(yield* versionFinding(Option.getOrThrow(yield* registry.sessionFor(file))));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect(
		"a config change with no live session installs nothing and runs onDispose and onEntryChanged zero times (control for the cases above)",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject();
				const disposed: Array<string> = [];
				const changed: Array<string> = [];
				const registry = yield* makeSessionRegistry({
					delay: "10 millis",
					maxWait: "10 seconds",
					onRevalidate: () => Effect.void,
					onDispose: (oldHandle) => Effect.sync(() => void disposed.push(oldHandle.bundleRoot)),
					onEntryChanged: (handle) => Effect.sync(() => void changed.push(handle.bundleRoot)),
				});
				yield* registry.setFolders([root]);
				const configPath = join(root, ".okfit.toml");
				yield* Effect.promise(() => writeFile(configPath, FIXED_CONFIG, "utf8"));
				yield* registry.configChanged([configPath]);
				assert.deepStrictEqual(disposed, []);
				assert.deepStrictEqual(changed, []);
				assert.strictEqual((yield* registry.sessions).length, 0);
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect(
		"(c) two folders resolving to one bundle root share one session, listed once; removing one folder keeps it, removing the last disposes it once",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject();
				const bundleRoot = join(root, "okf");
				const disposed: Array<string> = [];
				const registry = yield* makeSessionRegistry({
					delay: "10 millis",
					maxWait: "10 seconds",
					onRevalidate: () => Effect.void,
					onDispose: (oldHandle) => Effect.sync(() => void disposed.push(oldHandle.bundleRoot)),
				});
				yield* registry.setFolders([root, bundleRoot]);
				// README.md is owned by the outer folder and outside the bundle: none, but it resolves that folder.
				assert.isTrue(Option.isNone(yield* registry.sessionFor(join(root, "README.md"))));
				const inner = Option.getOrThrow(yield* registry.sessionFor(join(bundleRoot, "modules", "alpha.md")));
				// Both folders are now resolved; one session serves the shared root.
				assert.strictEqual((yield* registry.sessions).length, 1);

				yield* registry.removeFolders([root]);
				assert.deepStrictEqual(disposed, []);
				assert.strictEqual(
					Option.getOrThrow(yield* registry.sessionFor(join(bundleRoot, "modules", "alpha.md"))).session,
					inner.session,
				);

				yield* registry.removeFolders([bundleRoot]);
				assert.deepStrictEqual(disposed, [bundleRoot]);
				assert.strictEqual((yield* registry.sessions).length, 0);
			}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("the longest matching folder owns a nested document", () =>
		Effect.gen(function* () {
			const outer = yield* copyFixtureProject();
			const inner = yield* copyFixtureProject();
			// inner is not under outer on disk; simulate nesting by registering outer's parent and outer itself.
			const registry = yield* make();
			yield* registry.setFolders([join(outer.root, ".."), outer.root]);
			const handle = Option.getOrThrow(yield* registry.sessionFor(join(outer.root, "okf", "modules", "alpha.md")));
			assert.strictEqual(handle.folder, outer.root);
			void inner;
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a malformed folder's config error is logged exactly once across repeated lookups", () => {
		const entries: Array<CapturedLog> = [];
		const capturingLogger = Logger.make<unknown, void>((options) => {
			entries.push({ level: options.logLevel, message: options.message as ReadonlyArray<unknown> });
		});

		return Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			yield* Effect.promise(() => writeFile(join(root, ".okfit.toml"), BROKEN_CONFIG, "utf8"));

			const registry = yield* make();
			yield* registry.setFolders([root]);
			const file = join(root, "okf", "modules", "alpha.md");
			yield* registry.sessionFor(file);
			yield* registry.sessionFor(file);
			yield* registry.sessionFor(file);

			const warnings = entries.filter(
				(entry) => entry.level === "Warn" && entry.message.some((part) => String(part).includes(root)),
			);
			assert.strictEqual(warnings.length, 1);
		}).pipe(Effect.scoped, Effect.provide(platform), Effect.provide(Logger.layer([capturingLogger])));
	});

	it.effect("a retry that fails with a different error logs again (control for logged-once)", () => {
		const entries: Array<CapturedLog> = [];
		const capturingLogger = Logger.make<unknown, void>((options) => {
			entries.push({ level: options.logLevel, message: options.message as ReadonlyArray<unknown> });
		});

		return Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			yield* Effect.promise(() => writeFile(join(root, ".okfit.toml"), BROKEN_CONFIG, "utf8"));
			const registry = yield* make();
			yield* registry.setFolders([root]);
			const file = join(root, "okf", "modules", "alpha.md");
			yield* registry.sessionFor(file);
			yield* Effect.promise(() => writeFile(join(root, ".okfit.toml"), OTHER_BROKEN_CONFIG, "utf8"));
			yield* registry.sessionFor(file);

			const warnings = entries.filter(
				(entry) => entry.level === "Warn" && entry.message.some((part) => String(part).includes(root)),
			);
			assert.strictEqual(warnings.length, 2);
		}).pipe(Effect.scoped, Effect.provide(platform), Effect.provide(Logger.layer([capturingLogger])));
	});

	it.effect("folders reports the workspace folder set in insertion order; removeFolders drops from it", () =>
		Effect.gen(function* () {
			const a = yield* copyFixtureProject();
			const b = yield* copyFixtureProject();
			const registry = yield* make();
			assert.deepStrictEqual(yield* registry.folders, []);
			yield* registry.setFolders([a.root, b.root]);
			assert.deepStrictEqual(yield* registry.folders, [a.root, b.root]);
			yield* registry.removeFolders([a.root]);
			assert.deepStrictEqual(yield* registry.folders, [b.root]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});

describe("SessionRegistry config details (#499, #501)", () => {
	it.effect("a session built from a discovered config names that file in the stale-version message", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const configPath = join(root, ".okfit.toml");
			const config = yield* Effect.promise(() => readFile(configPath, "utf8"));
			yield* Effect.promise(() => writeFile(configPath, `okf_version = "0.3"\n${config}`, "utf8"));
			const registry = yield* make();
			yield* registry.setFolders([root]);
			const handle = Option.getOrThrow(yield* registry.sessionFor(join(root, "okf", "modules", "alpha.md")));
			const result = validatedOf(
				yield* handle.session.revalidate({
					now: DateTime.makeUnsafe("2026-09-22T00:00:00Z"),
					tier: "edit",
				}),
			);
			const stale = result.current.get("")?.find((d) => d.code === "config-okf-version-stale");
			assert.isDefined(stale);
			assert.include(stale?.message, `okf_version in ${configPath} is "0.3"`);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("the config warning carries every bad key", () => {
		const entries: Array<CapturedLog> = [];
		const capturingLogger = Logger.make<unknown, void>((options) => {
			entries.push({ level: options.logLevel, message: options.message as ReadonlyArray<unknown> });
		});
		return Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			yield* Effect.promise(() =>
				writeFile(
					join(root, ".okfit.toml"),
					'[lint]\nmissing_index = "loud"\n\n[bundle]\npath = 3\n\n[lifecycle]\ndefault_stale_after = "soon"\n',
					"utf8",
				),
			);
			const registry = yield* make();
			yield* registry.setFolders([root]);
			yield* registry.sessionFor(join(root, "okf", "modules", "alpha.md"));
			const warnings = entries.filter((e) => e.level === "Warn").map((e) => e.message.map(String).join(" "));
			assert.strictEqual(warnings.length, 1);
			for (const key of ["lint.missing_index", "bundle.path", "lifecycle.default_stale_after"]) {
				assert.include(warnings[0], key);
			}
		}).pipe(Effect.scoped, Effect.provide(platform), Effect.provide(Logger.layer([capturingLogger])));
	});

	it.effect("a config that adds the set tables and a local file still serves the [bundle] bundle, as before", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const plain = yield* make();
			yield* plain.setFolders([root]);
			const before = Option.getOrThrow(yield* plain.sessionFor(join(root, "okf", "modules", "alpha.md")));

			yield* addSetTables(root, { own: true });
			const registry = yield* make();
			yield* registry.setFolders([root]);
			const after = Option.getOrThrow(yield* registry.sessionFor(join(root, "okf", "modules", "alpha.md")));
			assert.strictEqual(after.bundleRoot, before.bundleRoot);
			assert.strictEqual(after.bundleRoot, join(root, "okf"));
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("a set with no [bundle] table is resolved, not refused: the undeclared okf/ is outside every bundle", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			yield* addSetTables(root, { own: false });
			const registry = yield* make();
			yield* registry.setFolders([root]);
			// the default okf/ directory exists on disk, but the set does not describe it
			const own = yield* registry.sessionFor(join(root, "okf", "modules", "alpha.md"), { resolve: true });
			assert.isTrue(Option.isNone(own.handle));
			assert.strictEqual(own.choice?._tag, "Outside");
			assert.strictEqual(own.resolution?._tag, "Resolved");
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});

describe("the checkout boundary", () => {
	it.effect("a [bundle] path through a checkout's link out builds no session and logs why", () => {
		const entries: Array<CapturedLog> = [];
		const capturingLogger = Logger.make<unknown, void>((options) => {
			entries.push({ level: options.logLevel, message: options.message as ReadonlyArray<unknown> });
		});
		return Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const outside = yield* linkBundleOutOfCheckout(root);
			const registry = yield* make();
			yield* registry.setFolders([root]);
			assert.isTrue(
				Option.isNone(yield* registry.sessionFor(join(root, "bundles", "shared", "kit", "modules", "alpha.md"))),
			);
			assert.isTrue(Option.isNone(yield* registry.sessionFor(join(outside, "modules", "alpha.md"))));
			assert.strictEqual((yield* registry.sessions).length, 0);
			const logged = entries.flatMap((entry) => entry.message.map(String)).join(" ");
			assert.include(logged, "leaves the checkout");
			assert.include(logged, 'checkout "shared"');
		}).pipe(Effect.scoped, Effect.provide(platform), Effect.provide(Logger.layer([capturingLogger])));
	});
});

describe("a folder removed while its resolution runs", () => {
	it.effect("leaves nothing behind: no set publish, no installed session and no folder in the window", () =>
		Effect.gen(function* () {
			const { root } = yield* copyFixtureProject();
			const config = join(root, ".okfit.toml");
			const gate = MemoryFileSystem.gate({ path: config, times: 1 });
			yield* Effect.gen(function* () {
				const resolves: Array<string> = [];
				const dropped: Array<string> = [];
				const registry = yield* makeSessionRegistry({
					delay: "10 millis",
					maxWait: "10 seconds",
					onRevalidate: () => Effect.void,
					onDispose: () => Effect.void,
					onResolve: (folder) => Effect.sync(() => void resolves.push(folder)),
					onFolderDropped: (folder) => Effect.sync(() => void dropped.push(folder)),
				});
				yield* registry.setFolders([root]);
				const resolving = yield* Effect.forkChild(
					registry.sessionFor(join(root, "okf", "modules", "alpha.md"), { resolve: true }),
					{ startImmediately: true },
				);
				yield* Deferred.await(gate.arrived);
				// The folder goes while its resolution is held at the config read; the window removes it after that resolution.
				const removing = yield* Effect.forkChild(registry.removeFolders([root]), { startImmediately: true });
				yield* Effect.yieldNow;
				assert.isUndefined(resolving.pollUnsafe(), "control: the resolution is still held");

				yield* Deferred.succeed(gate.release, undefined);
				yield* Fiber.join(resolving);
				yield* Fiber.join(removing);

				assert.deepStrictEqual(dropped, [root], "control: the folder was dropped");
				assert.deepStrictEqual(resolves, [], "a resolution of a folder no longer held publishes nothing");
				assert.strictEqual((yield* registry.sessions).length, 0);
				// The window forgot the folder: a config event over the dropped folder's config resolves nothing.
				yield* registry.configChanged([config]);
				assert.deepStrictEqual(resolves, [], "the window still held the folder: a config event resolved it again");
			}).pipe(Effect.provide(platformWithHeldRead(gate)), Effect.provideService(Scheduler.MaxOpsBeforeYield, 1));
		}).pipe(Effect.scoped),
	);
});
