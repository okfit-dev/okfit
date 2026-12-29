import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { PluginResolver } from "@okfit/engine";
import { BUILTIN_PLUGINS } from "@okfit/profiles/builtin";
import { Effect, Layer } from "effect";
import type { ServeHarness } from "../utils/harness.js";
import { makeServeHarness } from "../utils/harness.js";
import {
	WATCHING_CLIENT,
	addPackagePlugin,
	addPathPlugin,
	cachePackage,
	installPackage,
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
	noteOn,
	patternOf,
	registeredModules,
	registrations,
	watched,
} from "../utils/watching.js";

// A plugin's module is watched wherever it is from, a file or an installed package, and whether or not it loaded: that is
// how an edit that repairs one is seen, and an edit that breaks one leaves the last good one in force.

const OPEN = "okf/modules/alpha.md";
const CONFIG = ".okfit.toml";
const THROWS = 'throw new Error("not today");\n';

const serving = Effect.gen(function* () {
	const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
	h.onServerRequest(REGISTER, () => null);
	h.onServerRequest(UNREGISTER, () => null);
	return h;
});

/** Waits until the plugin's check reports `message` on the open file. */
const untilNote = (h: ServeHarness, message: string) =>
	h.drainUntil(
		(publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).some((found) => found.message === message),
		"20 seconds",
	);

/** Waits until the config file has the finding of a plugin that throws, or has none. */
const untilRefused = (h: ServeHarness, refused: boolean) =>
	h.drainUntil(
		(publish) =>
			publish.uri === h.uriOf(CONFIG) &&
			publish.diagnostics.some(
				({ code, message }) => code === "plugin-unloadable" && String(message).includes("not today"),
			) === refused,
		"20 seconds",
	);

/** Waits until the config file has a finding whose message holds `says`. */
const untilConfigSays = (h: ServeHarness, says: string) =>
	h.drainUntil(
		(publish) =>
			publish.uri === h.uriOf(CONFIG) && publish.diagnostics.some(({ message }) => String(message).includes(says)),
		"20 seconds",
	);

/** The two places a plugin comes from: each declares `wp` with the module `text` and answers the module's file. */
const PLACES = {
	"a file of the project": (root: string, text: string) =>
		Effect.gen(function* () {
			yield* addPathPlugin(root, uniqueKey());
			const module = join(root, "plug", "wp.js");
			yield* rewrite(module, text);
			return yield* realOf(module);
		}),
	"an installed package": (root: string, text: string) =>
		Effect.gen(function* () {
			yield* Effect.promise(() => appendFile(join(root, CONFIG), '\n[bundle]\npath = "okf"\nprofile = "none"\n'));
			yield* addPackagePlugin(root, "wp", text);
			return yield* realOf(join(root, "node_modules", "@acme", "wp", "index.js"));
		}),
};

describe("the modules the client is asked to watch", () => {
	it.live(
		"are those of every plugin: a file, a package at its real path, and one that did not load",
		() =>
			Effect.gen(function* () {
				const h = yield* serving;
				const file = yield* PLACES["a file of the project"](h.root, moduleText(uniqueKey()));
				yield* addPackagePlugin(h.root, "good", moduleText(uniqueKey()).replaceAll("wp", "good"));
				yield* addPackagePlugin(h.root, "bad", THROWS);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* untilNote(h, "a module");
				yield* registeredModules(h);
				const store = (name: string) => realOf(join(h.root, "node_modules", "@acme", name, "index.js"));
				const expected = [file, yield* store("good"), yield* store("bad")].map(patternOf);
				const [only, ...rest] = registrations(h.serverRequests);
				assert.lengthOf(rest, 0);
				assert.sameDeepMembers([...(only ?? [])], expected);
				assert.include(
					JSON.stringify(expected),
					".pnpm",
					"control: a package's module is watched where its link leads",
				);
			}),
		60_000,
	);
});

describe("a plugin repaired and broken while the server runs", () => {
	for (const [place, add] of Object.entries(PLACES)) {
		it.live(
			`from ${place}: the repair clears its finding, and a version that throws keeps the last good one`,
			() =>
				Effect.gen(function* () {
					const key = uniqueKey();
					const h = yield* serving;
					const module = yield* add(h.root, THROWS);
					yield* h.initialize;
					yield* h.open(OPEN);
					yield* untilRefused(h, true);
					yield* registeredModules(h);
					assert.deepStrictEqual(registrations(h.serverRequests), [[patternOf(module)]]);

					yield* rewrite(module, moduleText(key, "repaired"));
					yield* watched(h, [module]);
					// The order of the two publishes is the server's own, so wait for whichever is last.
					const seen = { note: false, clear: false };
					yield* h.drainUntil((publish) => {
						if (publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0) seen.note = true;
						if (publish.uri === h.uriOf(CONFIG)) seen.clear = publish.diagnostics.length === 0;
						return seen.note && seen.clear;
					}, "20 seconds");

					yield* rewrite(module, THROWS);
					yield* watched(h, [module]);
					yield* untilRefused(h, true);
					// The last good one still judges: an edit of the open file is reported by it.
					yield* h.change(OPEN, "---\ntype: Module\ntitle: Alpha\ndescription: Edited.\n---\n\n# Alpha\n");
					yield* untilNote(h, "repaired");
					assert.strictEqual(loadsOf(key), 1);
				}),
			90_000,
		);
	}
});

describe("a plugin that is not there while the server runs", () => {
	it.live(
		"a file deleted and made again is seen both times, for its path is watched all along",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* serving;
				yield* addPathPlugin(h.root, key);
				const module = yield* realOf(join(h.root, "plug", "wp.js"));
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* untilNote(h, "a module");
				yield* registeredModules(h);

				yield* Effect.promise(() => rm(module));
				yield* watched(h, [module]);
				yield* untilConfigSays(h, "does not exist");
				yield* rewrite(module, moduleText(key, "made again"));
				yield* watched(h, [module]);
				yield* untilNote(h, "made again");
				// One registration, never taken back: the client's watcher did not go away with the file.
				assert.deepStrictEqual(registrations(h.serverRequests), [[patternOf(module)]]);
			}),
		90_000,
	);

	it.live(
		"a package that is not installed is seen when its package.json comes, and its module is watched from then on",
		() =>
			Effect.gen(function* () {
				const h = yield* serving;
				yield* Effect.promise(() =>
					appendFile(
						join(h.root, CONFIG),
						'\n[bundle]\npath = "okf"\nprofile = "none"\n\n[plugins.wp]\npackage = "@acme/wp"\n',
					),
				);
				const manifest = join(yield* realOf(h.root), "node_modules", "@acme", "wp", "package.json");
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* untilConfigSays(h, "not installed");
				yield* registeredModules(h);
				assert.deepStrictEqual(registrations(h.serverRequests), [[patternOf(manifest)]]);

				yield* installPackage(h.root, "wp", moduleText(uniqueKey(), "installed"));
				yield* watched(h, [manifest]);
				yield* untilNote(h, "installed");
				yield* registeredModules(h, 2);
				const module = yield* realOf(join(h.root, "node_modules", "@acme", "wp", "index.js"));
				assert.deepStrictEqual(registrations(h.serverRequests).at(-1), [patternOf(module)]);
			}),
		90_000,
	);

	it.live(
		"one that `okfit plugins install` downloads while the server runs is loaded, with no restart",
		() =>
			Effect.gen(function* () {
				const home = yield* realOf(yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-lsp-cache-"))));
				const cache = join(home, ".cache", "okfit", "plugins");
				const h = yield* makeServeHarness({
					clientCapabilities: WATCHING_CLIENT,
					platform: Layer.merge(testPlatformAt(home), PluginResolver.layer({ builtins: BUILTIN_PLUGINS, cache })),
				});
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* Effect.promise(() =>
					appendFile(
						join(h.root, CONFIG),
						'\n[bundle]\npath = "okf"\nprofile = "none"\n\n[plugins.wp]\npackage = "@acme/wp"\nversion = "1.0.0"\n',
					),
				);
				const inModules = join(yield* realOf(h.root), "node_modules", "@acme", "wp", "package.json");
				const inCache = join(cache, "default", "@acme", "wp", "1.0.0", "package.json");
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* untilConfigSays(h, "okfit plugins install");
				yield* registeredModules(h);
				assert.sameDeepMembers(
					[...(registrations(h.serverRequests)[0] ?? [])],
					[patternOf(inModules), patternOf(inCache)],
				);

				const dir = yield* cachePackage(cache, "wp", moduleText(uniqueKey(), "downloaded"));
				yield* watched(h, [inCache]);
				yield* untilNote(h, "downloaded");
				yield* registeredModules(h, 2);
				assert.deepStrictEqual(registrations(h.serverRequests).at(-1), [patternOf(join(dir, "index.js"))]);
			}),
		90_000,
	);

	it.live(
		"a file it imports that comes later is seen at the next event for the plugin, and no keystroke imports it",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* serving;
				yield* addPathPlugin(h.root, key);
				const module = yield* realOf(join(h.root, "plug", "wp.js"));
				yield* rewrite(module, `import "./late.js";\n${moduleText(key, "with its helper")}`);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* untilConfigSays(h, "late.js");
				yield* rewrite(join(h.root, "plug", "late.js"), "export {};\n");
				for (let turn = 0; turn < 5; turn++) {
					yield* h.change(OPEN, `---\ntype: Module\ntitle: Alpha\ndescription: Edit ${turn}.\n---\n\n# Alpha\n`);
					yield* Effect.sleep("300 millis");
				}
				assert.strictEqual(loadsOf(key), 0, "a keystroke imported the module");
				// The plugin is saved again, its text unchanged.
				yield* watched(h, [module]);
				yield* untilNote(h, "with its helper");
				assert.strictEqual(loadsOf(key), 1);
			}),
		90_000,
	);
});
