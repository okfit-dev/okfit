import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { makeServeHarness, notify, request } from "../utils/harness.js";
import {
	WATCHING_CLIENT,
	addPathPlugin,
	linkPluginOutside,
	loadsOf,
	moduleText,
	realOf,
	rewrite,
	uniqueKey,
} from "../utils/pathPlugin.js";
import { testPlatformAt } from "../utils/platform.js";
import {
	REGISTER,
	UNREGISTER,
	allRegistrations,
	asked,
	isUserFileWatcher,
	noteOn,
	patternOf,
	registeredModules,
	registrations,
	watched,
} from "../utils/watching.js";

// The module of a plugin is a config source: the language server asks the client to watch the file it was read from (and
// only one the engine confined), reads it again when it changes, and applies the same gate it applied the first time.

const OPEN = "okf/modules/alpha.md";
describe("watching a plugin's module", () => {
	it.live(
		"asks the client to watch the module, by relative pattern, and nothing else",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathPlugin(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				const module = yield* realOf(join(h.root, "plug", "wp.js"));
				yield* registeredModules(h);
				const [only, ...rest] = registrations(h.serverRequests);
				assert.lengthOf(rest, 0);
				assert.deepStrictEqual([...(only ?? [])], [patternOf(module)]);
			}),
		60_000,
	);

	it.live(
		"watches the user's own config, and a load_plugins = false written there takes effect without an edit in the project",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const home = mkdtempSync(join(tmpdir(), "okfit-lsp-home-"));
				const h = yield* makeServeHarness({
					clientCapabilities: WATCHING_CLIENT,
					platform: testPlatformAt(home),
				});
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathPlugin(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				yield* asked(h, REGISTER);
				const config = join(home, ".config", "okfit", "config.toml");
				const [first] = allRegistrations(h.serverRequests);
				assert.deepInclude((first ?? []).filter(isUserFileWatcher), patternOf(config));
				mkdirSync(dirname(config), { recursive: true });
				yield* rewrite(config, "load_plugins = false\n");
				yield* watched(h, [config]);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length === 0, "20 seconds");
				assert.strictEqual(loadsOf(key), 1);
			}),
		60_000,
	);

	it.live(
		"a client that does not declare relative watch patterns is asked for nothing",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({
					clientCapabilities: { workspace: { didChangeWatchedFiles: { dynamicRegistration: true } } },
				});
				yield* addPathPlugin(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				assert.deepStrictEqual(
					h.serverRequests.filter((request) => request.method === REGISTER || request.method === UNREGISTER),
					[],
				);
			}),
		60_000,
	);

	it.live(
		"a plugin reached through a link that leaves the project is refused, read by nothing and watched by nothing",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const outside = join(mkdtempSync(join(tmpdir(), "okfit-lsp-outside-")), "plug");
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* linkPluginOutside(h.root, key, outside);
				yield* h.initialize;
				yield* h.open(OPEN);
				const config = yield* h.drainUntil(
					(publish) =>
						publish.uri === h.uriOf(".okfit.toml") &&
						publish.diagnostics.some((diagnostic) => diagnostic.code === "plugin-unloadable"),
					"20 seconds",
				);
				assert.include(String(config.diagnostics[0]?.message), "outside the repository");
				assert.strictEqual(loadsOf(key), 0);
				yield* Effect.sleep("500 millis");
				assert.deepStrictEqual(registrations(h.serverRequests), []);
			}),
		60_000,
	);

	it.live(
		"a file whose name is a glob is not watched: the pattern would name other files",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathPlugin(h.root, key, { module: "we{ird}.js" });
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				yield* asked(h, REGISTER);
				yield* Effect.sleep("500 millis");
				assert.deepStrictEqual(registrations(h.serverRequests), []);
			}),
		60_000,
	);

	it.live(
		"a client that refuses the registration is asked once",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => {
					throw new Error("no");
				});
				yield* addPathPlugin(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				yield* asked(h, REGISTER);
				const module = yield* realOf(join(h.root, "plug", "wp.js"));
				yield* rewrite(module, moduleText(key, "second text"));
				yield* watched(h, [module]);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN), "20 seconds");
				assert.lengthOf(allRegistrations(h.serverRequests), 1);
			}),
		60_000,
	);
});

describe("a plugin edited just before shutdown", () => {
	it.live(
		"is not read again: the events still gathered are dropped, not flushed into a reload",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathPlugin(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				assert.strictEqual(loadsOf(key), 1);
				const module = yield* realOf(join(h.root, "plug", "wp.js"));
				yield* rewrite(module, moduleText(key, "second text"));
				// the burst is still inside its quiet period when the client asks the server to shut down
				yield* watched(h, [module]);
				yield* request(h.client, "shutdown", null);
				yield* notify(h.client, "exit", null);
				yield* Fiber.join(h.listening);
				// longer than the quiet period: a delivery that was only deferred would have landed by now
				yield* Effect.sleep("600 millis");
				assert.strictEqual(loadsOf(key), 1);
			}),
		60_000,
	);
});

describe("a plugin edited in place", () => {
	it.live(
		"a changed module is read again, a refused one keeps the last good findings and says so on the config file, a fix applies",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathPlugin(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				const first = yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0,
					"20 seconds",
				);
				assert.strictEqual(noteOn(first)[0]?.message, "a module");
				const module = yield* realOf(join(h.root, "plug", "wp.js"));

				yield* rewrite(module, moduleText(key, "second text"));
				yield* watched(h, [module]);
				const second = yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).some((d) => d.message === "second text"),
					"20 seconds",
				);
				assert.isAbove(noteOn(second).length, 0);
				assert.strictEqual(loadsOf(key), 2);

				yield* rewrite(module, "export default 42;\n");
				yield* watched(h, [module]);
				const refusal = yield* h.drainUntil(
					(publish) =>
						publish.uri === h.uriOf(".okfit.toml") &&
						publish.diagnostics.some((diagnostic) => diagnostic.code === "plugin-unloadable"),
					"20 seconds",
				);
				assert.include(String(refusal.diagnostics[0]?.message), "wp");
				// the last good plugin still reports: nothing published for the module's file took the finding away
				for (const publish of yield* h.pollPublished) {
					if (publish.uri === h.uriOf(OPEN)) assert.isAbove(noteOn(publish).length, 0);
				}
				assert.strictEqual(loadsOf(key), 2);

				yield* rewrite(module, moduleText(key, "third text"));
				yield* watched(h, [module]);
				yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf(".okfit.toml") && publish.diagnostics.length === 0,
					"20 seconds",
				);
			}),
		90_000,
	);

	it.live(
		"load_plugins turned false takes effect without a restart, and no module is imported after it",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathPlugin(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				assert.strictEqual(loadsOf(key), 1);
				const config = join(h.root, ".okfit.toml");
				const text = yield* Effect.promise(() => import("node:fs/promises").then((fs) => fs.readFile(config, "utf8")));
				yield* rewrite(config, `load_plugins = false\n${text}`);
				yield* watched(h, [config]);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length === 0, "20 seconds");

				const module = yield* realOf(join(h.root, "plug", "wp.js"));
				yield* rewrite(module, moduleText(key, "after the switch"));
				yield* watched(h, [module]);
				yield* Effect.sleep("500 millis");
				for (const publish of yield* h.pollPublished) {
					if (publish.uri === h.uriOf(OPEN)) assert.lengthOf(noteOn(publish), 0);
				}
				assert.strictEqual(loadsOf(key), 1);
			}),
		90_000,
	);
});
