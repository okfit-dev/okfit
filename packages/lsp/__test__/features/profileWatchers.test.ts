import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect, Fiber } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { makeServeHarness, notify, request } from "../utils/harness.js";
import {
	MANIFEST,
	WATCHING_CLIENT,
	addPathProfile,
	linkProfileOutside,
	loadsOf,
	moduleText,
	realOf,
	rewrite,
	uniqueKey,
} from "../utils/pathProfile.js";

// A profile is a config source: the language server asks the client to watch the files the profile was read from (and only
// those the engine confined), reads them again when they change, and applies the same gate it applied the first time.

const OPEN = "okf/modules/alpha.md";
const REGISTER = "client/registerCapability";
const UNREGISTER = "client/unregisterCapability";

interface Watcher {
	readonly globPattern: { readonly baseUri: string; readonly pattern: string };
	readonly kind: number;
}

/** The grants file the server watches beside the profile files: the user's `profile-grants.json` in the application's data directory. */
const GRANTS_FILE = "profile-grants.json";
const isGrantsWatcher = (watcher: Watcher): boolean => watcher.globPattern.pattern === GRANTS_FILE;
/** The user's and the system's own config files, watched beside the grants file. */
const isUserFileWatcher = (watcher: Watcher): boolean =>
	isGrantsWatcher(watcher) || watcher.globPattern.pattern === "config.toml";

/** The watchers of every registration the server asked for that names a profile file, in order, the ones of the user's files left out (the next test reads the grants file's): the first registration, made before any profile is read, holds those alone. */
const allRegistrations = (requests: ReadonlyArray<{ readonly method: string; readonly params: unknown }>) =>
	requests
		.filter((request) => request.method === REGISTER)
		.map(
			(request) =>
				(request.params as { registrations: ReadonlyArray<{ registerOptions: { watchers: ReadonlyArray<Watcher> } }> })
					.registrations[0]?.registerOptions.watchers ?? [],
		);
const registrations = (requests: ReadonlyArray<{ readonly method: string; readonly params: unknown }>) =>
	allRegistrations(requests)
		.map((watchers) => watchers.filter((watcher) => !isUserFileWatcher(watcher)))
		.filter((watchers) => watchers.length > 0);

/** Waits until the server has asked `count` times for `method`; fails the test when it has not within ten seconds. */
const asked = (h: { readonly serverRequests: ReadonlyArray<{ readonly method: string }> }, method: string, count = 1) =>
	Effect.gen(function* () {
		for (let turn = 0; turn < 200; turn++) {
			if (h.serverRequests.filter((request) => request.method === method).length >= count) return;
			yield* Effect.sleep("50 millis");
		}
		assert.fail(`the server never sent ${method} ${count} time(s)`);
	});

/** Waits until the server has registered `count` times for profile files (the first registration holds the user's files alone). */
const registeredProfiles = (
	h: { readonly serverRequests: ReadonlyArray<{ readonly method: string; readonly params: unknown }> },
	count = 1,
) =>
	Effect.gen(function* () {
		for (let turn = 0; turn < 200; turn++) {
			if (registrations(h.serverRequests).length >= count) return;
			yield* Effect.sleep("50 millis");
		}
		assert.fail(`the server never registered profile files ${count} time(s)`);
	});

const patternOf = (file: string): Watcher => ({
	globPattern: { baseUri: LspUri.fromPath(dirname(file), URI_OPTIONS), pattern: file.slice(dirname(file).length + 1) },
	kind: 7,
});

/** A `workspace/didChangeWatchedFiles` notification for `files` (changed). */
const watched = (h: { readonly client: Parameters<typeof notify>[0] }, files: ReadonlyArray<string>) =>
	notify(h.client, "workspace/didChangeWatchedFiles", {
		changes: files.map((file) => ({ uri: LspUri.fromPath(file, URI_OPTIONS), type: 2 })),
	});

const noteOn = (publish: {
	readonly diagnostics: ReadonlyArray<{ readonly code?: string | number; readonly message: string }>;
}) => publish.diagnostics.filter((diagnostic) => diagnostic.code === "wp/note");

describe("watching a profile's files", () => {
	it.live(
		"asks the client to watch the manifest and the module, by relative pattern, and nothing else",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				const manifest = yield* realOf(join(h.root, "prof", "okfit-profile.toml"));
				const module = yield* realOf(join(h.root, "prof", "checks.js"));
				yield* registeredProfiles(h);
				const [only, ...rest] = registrations(h.serverRequests);
				assert.lengthOf(rest, 0);
				assert.sameDeepMembers([...(only ?? [])], [patternOf(manifest), patternOf(module)]);
			}),
		60_000,
	);

	it.live(
		"watches the user's grants file too, in the application's data directory",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* asked(h, REGISTER);
				const [only] = allRegistrations(h.serverRequests);
				const grants = (only ?? []).filter(isGrantsWatcher);
				assert.lengthOf(grants, 1);
				assert.strictEqual(grants[0]?.kind, 7);
				assert.match(grants[0]?.globPattern.baseUri ?? "", /\/okfit$/u);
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
				yield* addPathProfile(h.root, key);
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
		"a profile reached through a link that leaves the project is refused, read by nothing and watched by nothing",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const outside = join(mkdtempSync(join(tmpdir(), "okfit-lsp-outside-")), "prof");
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* linkProfileOutside(h.root, key, outside);
				yield* h.initialize;
				yield* h.open(OPEN);
				const config = yield* h.drainUntil(
					(publish) =>
						publish.uri === h.uriOf(".okfit.toml") &&
						publish.diagnostics.some((diagnostic) => diagnostic.code === "profile-unloadable"),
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
				yield* addPathProfile(h.root, key, { module: "we{ird}.js" });
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				yield* registeredProfiles(h);
				const manifest = yield* realOf(join(h.root, "prof", "okfit-profile.toml"));
				assert.deepStrictEqual(registrations(h.serverRequests), [[patternOf(manifest)]]);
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
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				yield* asked(h, REGISTER);
				const manifest = yield* realOf(join(h.root, "prof", "okfit-profile.toml"));
				yield* rewrite(manifest, MANIFEST.replace('default = "error"', 'default = "warn"'));
				yield* watched(h, [manifest]);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN), "20 seconds");
				assert.lengthOf(allRegistrations(h.serverRequests), 1);
			}),
		60_000,
	);
});

describe("a profile edited just before shutdown", () => {
	it.live(
		"is not read again: the events still gathered are dropped, not flushed into a reload",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				assert.strictEqual(loadsOf(key), 1);
				const module = yield* realOf(join(h.root, "prof", "checks.js"));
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

describe("a profile edited in place", () => {
	it.live(
		"a changed module is read again, a refused manifest keeps the last good findings and says so on the config file, a fix applies",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				const first = yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0,
					"20 seconds",
				);
				assert.strictEqual(noteOn(first)[0]?.message, "a module");
				const manifest = yield* realOf(join(h.root, "prof", "okfit-profile.toml"));
				const module = yield* realOf(join(h.root, "prof", "checks.js"));

				yield* rewrite(module, moduleText(key, "second text"));
				yield* watched(h, [module]);
				const second = yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).some((d) => d.message === "second text"),
					"20 seconds",
				);
				assert.isAbove(noteOn(second).length, 0);
				assert.strictEqual(loadsOf(key), 2);

				yield* rewrite(manifest, "[profile\nname = broken\n");
				yield* watched(h, [manifest]);
				const refusal = yield* h.drainUntil(
					(publish) =>
						publish.uri === h.uriOf(".okfit.toml") &&
						publish.diagnostics.some((diagnostic) => diagnostic.code === "profile-unloadable"),
					"20 seconds",
				);
				assert.include(String(refusal.diagnostics[0]?.message), "not valid TOML");
				// the last good profile still reports: nothing published for the module's file took the finding away
				for (const publish of yield* h.pollPublished) {
					if (publish.uri === h.uriOf(OPEN)) assert.isAbove(noteOn(publish).length, 0);
				}
				assert.strictEqual(loadsOf(key), 2);

				yield* rewrite(manifest, MANIFEST);
				yield* watched(h, [manifest]);
				yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf(".okfit.toml") && publish.diagnostics.length === 0,
					"20 seconds",
				);
			}),
		90_000,
	);

	it.live(
		"allow_code turned false takes effect without a restart, and no module is imported after it",
		() =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const h = yield* makeServeHarness({ clientCapabilities: WATCHING_CLIENT });
				h.onServerRequest(REGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				h.onServerRequest(UNREGISTER, () => null);
				yield* addPathProfile(h.root, key);
				yield* h.initialize;
				yield* h.open(OPEN);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length > 0, "20 seconds");
				assert.strictEqual(loadsOf(key), 1);
				const config = join(h.root, ".okfit.toml");
				const text = yield* Effect.promise(() => import("node:fs/promises").then((fs) => fs.readFile(config, "utf8")));
				yield* rewrite(config, text.replace("allow_code = true", "allow_code = false"));
				yield* watched(h, [config]);
				yield* h.drainUntil((publish) => publish.uri === h.uriOf(OPEN) && noteOn(publish).length === 0, "20 seconds");

				const module = yield* realOf(join(h.root, "prof", "checks.js"));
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
