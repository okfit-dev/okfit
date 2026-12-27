import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Deferred, Effect, Fiber, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { makeDiagnosticsFeature, makeRevalidatePublisher } from "../../src/features/diagnostics.js";
import { makeDocumentMemory } from "../../src/session/documents.js";
import type { SessionRegistryShape } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import type { RecordedNotification } from "../utils/fakeTransport.js";
import { makeBlockingTransport, makeRecordingTransport } from "../utils/fakeTransport.js";
import { copyFixtureProject } from "../utils/fixture.js";
import type { Published } from "../utils/harness.js";
import { notify } from "../utils/harness.js";
import { captureLogs, chainFailures } from "../utils/logs.js";
import { testPlatform } from "../utils/platform.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";
import { NOW, validatedOf } from "../utils/windowEngine.js";

/**
 * Config-reload and dropped-session cleanup, task 4 of the phase 4 plan
 * (phase 4 added config reload), as the window engine serves it: a config
 * edit is an event the window answers, a config that stops loading keeps its
 * last good value, and a changed entry installs a fresh handle instead of
 * rebuilding a session. These tests wire
 * `makeSessionRegistry` + `makeRevalidatePublisher` + `makeDiagnosticsFeature`
 * directly, the same three constructors `server.ts` composes, against a fake
 * transport that only records `sendNotification` calls -- no JSON-RPC round
 * trip, so `it.effect`'s virtual clock governs every debounce with
 * `TestClock.adjust`, unlike `server.test.ts`'s `it.live` harness.
 */

const platform = testPlatform();

const logs = captureLogs();

/**
 * Runs a test with the log captured and fails it when the revalidate chain logged a failure: a publisher that dies
 * inside a scheduled revalidate is swallowed by the chain's fiber, so a test that only reads the notifications would
 * pass over it.
 */
const guarded = <A, E>(test: Effect.Effect<A, E>): Effect.Effect<A, E> =>
	Effect.sync(() => logs.lines.splice(0)).pipe(
		Effect.andThen(test),
		Effect.provide(logs.layer),
		Effect.tap(() => Effect.sync(() => assert.deepStrictEqual(chainFailures(logs.lines), []))),
	);

/** The "old" config for test (a) and (b): status_missing "warn" instead of the base fixture's "off". */
const OLD_CONFIG_VARIANT_PATH = fileURLToPath(new URL("../fixtures/config-variant.okfit.toml", import.meta.url));
/** Malformed TOML, same as `registry.test.ts`'s: never builds a session. */
const BROKEN_CONFIG = "[lint\nbroken = ";
/** Malformed TOML whose error sits on a later line than {@link BROKEN_CONFIG}'s. */
const BROKEN_LATER_CONFIG = '[lint]\nstatus_missing = "off"\n\n\n\n[bundle\nbroken = ';
/** Replaces alpha.md's one link with a dangling one; used against any file whose disk text contains that line. */
const BROKEN_LINK = (text: string) => text.replace("See [Beta](beta.md).", "See [Nowhere](nowhere.md).");

interface RecordedPublish {
	readonly uri: string;
	readonly diagnostics: ReadonlyArray<{
		readonly code?: string | number;
		readonly severity?: number;
		readonly range?: { readonly start: { readonly line: number } };
	}>;
}

/** Every `textDocument/publishDiagnostics` call recorded so far, in order. */
const published = (notifications: ReadonlyArray<RecordedNotification>): ReadonlyArray<RecordedPublish> =>
	notifications
		.filter((notification) => notification.method === "textDocument/publishDiagnostics")
		.map((notification) => notification.params as RecordedPublish);

/**
 * A fresh fixture copy wired with a real registry, publisher and diagnostics
 * feature. The workspace folders are `root` alone unless `foldersOf` names
 * others; `prepare` runs on the copy before anything is served. `disposed` records the bundle root of every
 * `onDispose` call, `entryChanged` that of every `onEntryChanged` call and `revalidations` the tier of every revalidate
 * the scheduler ran.
 */
const setup = (
	foldersOf: (root: string) => ReadonlyArray<string> = (root) => [root],
	prepare?: (root: string) => Effect.Effect<void>,
) =>
	Effect.gen(function* () {
		const { root } = yield* copyFixtureProject({ okfVersion: "0.3" });
		if (prepare !== undefined) yield* prepare(root);
		const { transport, notifications } = makeRecordingTransport();
		const linksBox: { registry: SessionRegistryShape | undefined } = { registry: undefined };
		const publisher = yield* makeRevalidatePublisher(transport, yield* makeDocumentMemory(), {
			registry: () => linksBox.registry,
		});
		const disposed: Array<string> = [];
		const entryChanged: Array<string> = [];
		const revalidations: Array<string> = [];
		const registry = yield* makeSessionRegistry({
			delay: "10 millis",
			maxWait: "10 seconds",
			onRevalidate: (handle, tier) =>
				Effect.andThen(
					Effect.sync(() => void revalidations.push(tier)),
					publisher.publish(handle, tier),
				),
			onResolve: publisher.publishSet,
			onFolderDropped: publisher.clearSet,
			onEntryChanged: (handle) => Effect.sync(() => void entryChanged.push(handle.bundleRoot)),
			onDispose: (handle) =>
				Effect.andThen(
					Effect.sync(() => void disposed.push(handle.bundleRoot)),
					publisher.clear(handle.bundleRoot),
				),
		});
		linksBox.registry = registry;
		const feature = yield* makeDiagnosticsFeature(registry);
		yield* registry.setFolders(foldersOf(root));
		return {
			root,
			registry,
			feature,
			notifications,
			disposed,
			entryChanged,
			revalidations,
			alphaPath: join(root, "okf", "modules", "alpha.md"),
			betaPath: join(root, "okf", "modules", "beta.md"),
			configPath: join(root, ".okfit.toml"),
		};
	});

describe("config reload and dropped-session cleanup", () => {
	it.effect("a config change that drops a diagnostic clears it exactly once through the diff", () =>
		Effect.gen(function* () {
			const { root, registry, feature, notifications, alphaPath, betaPath, configPath } = yield* setup();
			const baseConfig = yield* Effect.promise(() => readFile(configPath, "utf8"));
			const oldConfig = yield* Effect.promise(() => readFile(OLD_CONFIG_VARIANT_PATH, "utf8"));
			yield* Effect.promise(() => writeFile(configPath, oldConfig, "utf8"));

			const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
			const betaUri = LspUri.fromPath(betaPath, URI_OPTIONS);
			const gammaPath = join(root, "okf", "modules", "gamma.md");
			const gammaUri = LspUri.fromPath(gammaPath, URI_OPTIONS);
			// gamma.md exists only in the overlay, with an explicit status, so status_missing never
			// flags it under either config: it is the "never touched" control.
			const gammaText =
				"---\ntype: Module\ntitle: Gamma\ndescription: A control concept that never has a diagnostic.\nresource: gamma.md\nx-okfit-kind: package\nstatus: stable\n---\n\n# Gamma\n";

			yield* feature.onDocumentEvent({
				kind: "open",
				path: alphaPath,
				text: yield* Effect.promise(() => readFile(alphaPath, "utf8")),
				version: 1,
			});
			yield* feature.onDocumentEvent({
				kind: "open",
				path: betaPath,
				text: yield* Effect.promise(() => readFile(betaPath, "utf8")),
				version: 1,
			});
			yield* feature.onDocumentEvent({ kind: "open", path: gammaPath, text: gammaText, version: 1 });
			let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;

			const initial = published(notifications);
			assert.isTrue(initial.some((p) => p.uri === alphaUri && p.diagnostics.some((d) => d.code === "status-missing")));
			assert.isTrue(initial.some((p) => p.uri === betaUri && p.diagnostics.some((d) => d.code === "status-missing")));
			assert.isFalse(initial.some((p) => p.uri === gammaUri));

			notifications.length = 0;
			yield* Effect.promise(() => writeFile(configPath, baseConfig, "utf8"));
			yield* feature.onWatchedFiles([configPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;

			const afterSwap = published(notifications);
			assert.deepStrictEqual(
				afterSwap.filter((p) => p.uri === alphaUri),
				[{ uri: alphaUri, diagnostics: [] }],
			);
			assert.deepStrictEqual(
				afterSwap.filter((p) => p.uri === betaUri),
				[{ uri: betaUri, diagnostics: [] }],
			);
			// Nothing else is sent: every notification is a clear, none twice (the rule drops the diagnostic of every
			// concept without a status, not only these two), and gamma is still never published.
			assert.isTrue(afterSwap.every((p) => p.diagnostics.length === 0));
			assert.strictEqual(new Set(afterSwap.map((p) => p.uri)).size, afterSwap.length);
			assert.strictEqual(notifications.length, afterSwap.length);
			assert.isFalse(afterSwap.some((p) => p.uri === gammaUri));
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"(b) an open document with unsaved text is still validated from its overlay after a config change, with one revalidate and no clear",
		() =>
			Effect.gen(function* () {
				const { registry, feature, notifications, revalidations, alphaPath, configPath } = yield* setup();
				const baseConfig = yield* Effect.promise(() => readFile(configPath, "utf8"));
				const alphaOnDisk = yield* Effect.promise(() => readFile(alphaPath, "utf8"));
				const brokenOverlay = BROKEN_LINK(alphaOnDisk);
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);

				yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: brokenOverlay, version: 1 });
				let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.isTrue(
					published(notifications).some(
						(p) => p.uri === alphaUri && p.diagnostics.some((d) => d.code === "broken-links"),
					),
				);

				notifications.length = 0;
				revalidations.length = 0;
				// Re-saving the same config content is still a config-file event (the watcher matches by
				// basename, not by content), so this exercises the event path without also changing what
				// alpha.md's diagnostics *should* be -- isolating the overlay behaviour this test targets.
				yield* Effect.promise(() => writeFile(configPath, baseConfig, "utf8"));
				yield* feature.onWatchedFiles([configPath]);
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;

				assert.deepStrictEqual(revalidations, ["full"]);
				// Nothing was cleared: the overlay is still what the root validates, though disk has the clean alpha.md.
				assert.deepStrictEqual(
					published(notifications).filter((p) => p.diagnostics.length === 0),
					[],
				);
				const validated = validatedOf(yield* handle.session.revalidate({ now: NOW, tier: "edit" }));
				assert.isTrue((validated.current.get("modules/alpha.md") ?? []).some((d) => d.code === "broken-links"));
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"(c) removing a workspace folder clears every URI it had published non-empty, once; a URI already cleared gets no second []",
		() =>
			Effect.gen(function* () {
				const { root, registry, feature, notifications, alphaPath, betaPath } = yield* setup();
				const alphaBroken = BROKEN_LINK(yield* Effect.promise(() => readFile(alphaPath, "utf8")));
				const betaOnDisk = yield* Effect.promise(() => readFile(betaPath, "utf8"));
				const betaBroken = `${betaOnDisk}\nSee [Nowhere](nowhere.md).\n`;
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const betaUri = LspUri.fromPath(betaPath, URI_OPTIONS);

				yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: alphaBroken, version: 1 });
				yield* feature.onDocumentEvent({ kind: "open", path: betaPath, text: betaBroken, version: 1 });
				let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.isTrue(published(notifications).some((p) => p.uri === alphaUri && p.diagnostics.length > 0));
				assert.isTrue(published(notifications).some((p) => p.uri === betaUri && p.diagnostics.length > 0));

				notifications.length = 0;
				// Fix beta only: its own next revalidate publishes [] and forgets it -- an ordinary publish,
				// not a dispose. This is the "already cleared" URI the removal below must not touch again.
				yield* feature.onDocumentEvent({ kind: "change", path: betaPath, text: betaOnDisk, version: 2 });
				handle = Option.getOrThrow(yield* registry.sessionFor(betaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.deepStrictEqual(
					published(notifications).filter((p) => p.uri === betaUri),
					[{ uri: betaUri, diagnostics: [] }],
				);

				notifications.length = 0;
				yield* registry.removeFolders([root]);
				// Only alpha, still remembered non-empty, is cleared by the removal.
				assert.deepStrictEqual(published(notifications), [{ uri: alphaUri, diagnostics: [] }]);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	// (d)
	it.effect(
		"a config that stops loading keeps every document diagnostic and puts one diagnostic on the config file",
		() =>
			Effect.gen(function* () {
				const { registry, feature, notifications, alphaPath, configPath } = yield* setup();
				const goodConfig = yield* Effect.promise(() => readFile(configPath, "utf8"));
				const alphaBroken = BROKEN_LINK(yield* Effect.promise(() => readFile(alphaPath, "utf8")));
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const configUri = LspUri.fromPath(configPath, URI_OPTIONS);

				yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: alphaBroken, version: 1 });
				let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.isTrue(published(notifications).some((p) => p.uri === alphaUri && p.diagnostics.length > 0));

				notifications.length = 0;
				yield* Effect.promise(() => writeFile(configPath, BROKEN_LATER_CONFIG, "utf8"));
				yield* feature.onWatchedFiles([configPath]);
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				// The last good config keeps serving: the whole of what the client hears is the one diagnostic on the file.
				assert.strictEqual(notifications.length, 1);
				const [onConfig] = published(notifications);
				assert.strictEqual(onConfig?.uri, configUri);
				assert.strictEqual(onConfig?.diagnostics.length, 1);
				assert.strictEqual(onConfig?.diagnostics[0]?.code, "config-invalid");
				assert.strictEqual(onConfig?.diagnostics[0]?.severity, 1);
				assert.isAbove(onConfig?.diagnostics[0]?.range?.start.line ?? 0, 0);
				assert.isTrue(Option.isSome(yield* registry.sessionFor(alphaPath)));

				notifications.length = 0;
				yield* Effect.promise(() => writeFile(configPath, goodConfig, "utf8"));
				yield* feature.onWatchedFiles([configPath]);
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				// Fixing the file clears the diagnostic on it once, and no document diagnostic is touched.
				assert.deepStrictEqual(published(notifications), [{ uri: configUri, diagnostics: [] }]);
				assert.strictEqual(notifications.length, 1);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"two folders that share a rejected config file carry one diagnostic on it, cleared once when it is fixed",
		() =>
			Effect.gen(function* () {
				const { root, registry, feature, notifications, alphaPath, configPath } = yield* setup((root) => [
					root,
					join(root, "okf"),
				]);
				const goodConfig = yield* Effect.promise(() => readFile(configPath, "utf8"));
				const alphaBroken = BROKEN_LINK(yield* Effect.promise(() => readFile(alphaPath, "utf8")));
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const configUri = LspUri.fromPath(configPath, URI_OPTIONS);

				// README.md is the outer folder's own document: it resolves that folder onto the shared root.
				yield* feature.onDocumentEvent({
					kind: "open",
					path: join(root, "README.md"),
					text: yield* Effect.promise(() => readFile(join(root, "README.md"), "utf8")),
					version: 1,
				});
				yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: alphaBroken, version: 1 });
				assert.strictEqual((yield* registry.sessions).length, 1);
				let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.isTrue(published(notifications).some((p) => p.uri === alphaUri && p.diagnostics.length > 0));

				notifications.length = 0;
				yield* Effect.promise(() => writeFile(configPath, BROKEN_CONFIG, "utf8"));
				yield* feature.onWatchedFiles([configPath]);
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				// Both folders keep the last good set and both report the rejection on the one file: it carries it once.
				const afterBreak = published(notifications);
				assert.strictEqual(afterBreak.length, 1);
				assert.strictEqual(afterBreak[0]?.uri, configUri);
				assert.strictEqual(afterBreak[0]?.diagnostics.length, 1);
				assert.strictEqual((yield* registry.sessions).length, 1);

				notifications.length = 0;
				yield* Effect.promise(() => writeFile(configPath, goodConfig, "utf8"));
				yield* feature.onWatchedFiles([configPath]);
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.deepStrictEqual(published(notifications), [{ uri: configUri, diagnostics: [] }]);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect("a syntax error that moves moves the diagnostic", () =>
		Effect.gen(function* () {
			const { registry, feature, notifications, alphaPath, configPath } = yield* setup();
			const configUri = LspUri.fromPath(configPath, URI_OPTIONS);
			yield* feature.onDocumentEvent({
				kind: "open",
				path: alphaPath,
				text: yield* Effect.promise(() => readFile(alphaPath, "utf8")),
				version: 1,
			});
			let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;

			notifications.length = 0;
			yield* Effect.promise(() => writeFile(configPath, BROKEN_CONFIG, "utf8"));
			yield* feature.onWatchedFiles([configPath]);
			const first = published(notifications).filter((p) => p.uri === configUri);
			assert.strictEqual(first.length, 1);
			const firstLine = first[0]?.diagnostics[0]?.range?.start.line;
			assert.isDefined(firstLine);

			notifications.length = 0;
			yield* Effect.promise(() => writeFile(configPath, BROKEN_LATER_CONFIG, "utf8"));
			yield* feature.onWatchedFiles([configPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			// Still broken, now further down the file: the one diagnostic on it is replaced, not left where it was.
			const second = published(notifications).filter((p) => p.uri === configUri);
			assert.strictEqual(second.length, 1);
			assert.strictEqual(second[0]?.diagnostics.length, 1);
			assert.isAbove(second[0]?.diagnostics[0]?.range?.start.line ?? 0, firstLine ?? 0);
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect("never good, fixed, broken again", () =>
		Effect.gen(function* () {
			const { registry, feature, notifications, alphaPath, configPath } = yield* setup(undefined, (root) =>
				Effect.promise(() => writeFile(join(root, ".okfit.toml"), BROKEN_CONFIG, "utf8")),
			);
			const goodConfig = yield* Effect.promise(() => readFile(OLD_CONFIG_VARIANT_PATH, "utf8"));
			const alphaBroken = BROKEN_LINK(yield* Effect.promise(() => readFile(alphaPath, "utf8")));
			const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
			const configUri = LspUri.fromPath(configPath, URI_OPTIONS);

			// Never good: one config-invalid on the file and nothing for any document.
			yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: alphaBroken, version: 1 });
			assert.deepStrictEqual(
				published(notifications).map((p) => [p.uri, p.diagnostics.map((d) => d.code)]),
				[[configUri, ["config-invalid"]]],
			);
			assert.isTrue(Option.isNone(yield* registry.sessionFor(alphaPath)));

			// Fixed: the file is cleared and the documents validate.
			notifications.length = 0;
			yield* Effect.promise(() => writeFile(configPath, goodConfig, "utf8"));
			yield* feature.onWatchedFiles([configPath]);
			yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: alphaBroken, version: 2 });
			let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.isTrue(published(notifications).some((p) => p.uri === configUri && p.diagnostics.length === 0));
			assert.isTrue(
				published(notifications).some(
					(p) => p.uri === alphaUri && p.diagnostics.some((d) => d.code === "broken-links"),
				),
			);

			// Broken again: the documents keep what they have and the file carries the rejection.
			notifications.length = 0;
			yield* Effect.promise(() => writeFile(configPath, BROKEN_CONFIG, "utf8"));
			yield* feature.onWatchedFiles([configPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.deepStrictEqual(
				published(notifications).map((p) => [p.uri, p.diagnostics.map((d) => d.code)]),
				[[configUri, ["config-invalid"]]],
			);
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect("a never-good folder whose set cannot exist publishes one config-invalid on its config file", () =>
		Effect.gen(function* () {
			const { registry, feature, notifications, alphaPath, configPath } = yield* setup(undefined, (root) =>
				Effect.promise(async () => {
					await mkdir(join(root, "other"));
					await writeFile(join(root, "other", "okfit.toml"), '[bundle]\npath = "."\nprofile = "none"\n', "utf8");
					await writeFile(join(root, "other", "index.md"), "# Other\n", "utf8");
					await writeFile(
						join(root, ".okfit.toml"),
						'[bundle]\npath = "okf"\nname = "dup"\n\n[bundles.dup]\npath = "other"\n',
						"utf8",
					);
				}),
			);
			const configUri = LspUri.fromPath(configPath, URI_OPTIONS);
			yield* feature.onDocumentEvent({
				kind: "open",
				path: alphaPath,
				text: yield* Effect.promise(() => readFile(alphaPath, "utf8")),
				version: 1,
			});
			yield* TestClock.adjust("20 millis");
			assert.isTrue(Option.isNone(yield* registry.sessionFor(alphaPath)));
			assert.deepStrictEqual(
				published(notifications).map((p) => [p.uri, p.diagnostics.map((d) => d.code)]),
				[[configUri, ["config-invalid"]]],
			);
			// Opened again, nothing new is said: the finding stays and is not republished.
			yield* feature.onDocumentEvent({
				kind: "open",
				path: alphaPath,
				text: yield* Effect.promise(() => readFile(alphaPath, "utf8")),
				version: 2,
			});
			assert.strictEqual(published(notifications).length, 1);
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect("(e) a watched non-config file change still schedules full and publishes (positive control)", () =>
		Effect.gen(function* () {
			const { registry, feature, notifications, alphaPath } = yield* setup();
			const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
			const alphaBroken = BROKEN_LINK(yield* Effect.promise(() => readFile(alphaPath, "utf8")));

			// Changed on disk directly, bypassing didChange/overlay entirely: only a watched-files
			// fan-out (not a document event) can be what notices this edit.
			yield* Effect.promise(() => writeFile(alphaPath, alphaBroken, "utf8"));
			// A session has to exist before a watched-files fan-out has anything to iterate.
			yield* Effect.asVoid(registry.sessionFor(alphaPath));
			yield* feature.onWatchedFiles([alphaPath]);
			const handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.isTrue(
				published(notifications).some(
					(p) => p.uri === alphaUri && p.diagnostics.some((d) => d.code === "broken-links"),
				),
			);
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"(f) an interrupt landing mid-send never desyncs `remember` from what the client received (discriminating: an interrupt that could land right after `remember` but before the send completes would drop the URI silently)",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject({ okfVersion: "0.3" });
				const alphaPath = join(root, "okf", "modules", "alpha.md");
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const armed = yield* Ref.make(false);
				const started = yield* Deferred.make<void>();
				const gate = yield* Deferred.make<void>();
				const { transport, notifications } = makeBlockingTransport(alphaUri, armed, started, gate);
				const publisher = yield* makeRevalidatePublisher(transport, yield* makeDocumentMemory());
				const registry = yield* makeSessionRegistry({
					delay: "10 millis",
					maxWait: "10 seconds",
					onRevalidate: publisher.publish,
					onDispose: (handle) => publisher.clear(handle.bundleRoot),
				});
				yield* registry.setFolders([root]);

				const alphaOnDisk = yield* Effect.promise(() => readFile(alphaPath, "utf8"));
				const alphaBroken = BROKEN_LINK(alphaOnDisk);

				// A session owning alpha.md, driven directly (not through the diagnostics feature or its
				// scheduler): this isolates the exact mechanism finding 1 describes -- a fiber running
				// `publisher.publish` gets externally interrupted -- from the registry's own dispose timing,
				// which real filesystem I/O in `buildEntry` would make the interrupt's arrival non-deterministic
				// relative to the test's own steps.
				const handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* handle.session.open(alphaPath, alphaBroken, 1);

				// First publish (unarmed): alpha has a broken link, so it becomes remembered non-empty.
				yield* publisher.publish(handle, "full");
				assert.isTrue(published(notifications).some((p) => p.uri === alphaUri && p.diagnostics.length > 0));

				notifications.length = 0;
				yield* handle.session.change(alphaPath, alphaOnDisk, 2);
				yield* Ref.set(armed, true);

				// Second publish: fixing alpha clears its diagnostics. Fork it so the test can interrupt it
				// mid-flight, exactly as `Scope.close` would interrupt the scheduler's chain fiber on a
				// rebuild or dispose.
				const publishFiber = yield* Effect.forkChild(publisher.publish(handle, "full"));
				yield* Deferred.await(started);

				// The send for alphaUri is in flight and blocked on `gate`; nothing has been recorded yet.
				assert.deepStrictEqual(published(notifications), []);

				// Request the interrupt now, with `startImmediately` so the request is delivered to
				// `publishFiber` before this fiber's next line runs, landing it squarely between the send and
				// `remember` (had the fix not made that span uninterruptible). Forked, since under the fix this
				// hangs until `gate` is released below.
				const interruptFiber = yield* Effect.forkChild(Fiber.interrupt(publishFiber), { startImmediately: true });

				// Release the blocked send: the fix's ordering (send, then remember, both uninterruptible)
				// means the notification always lands before the interrupt can take effect.
				yield* Deferred.succeed(gate, undefined);
				yield* Fiber.join(interruptFiber);

				// Exactly one [] for alphaUri. Under the pre-fix ordering (`remember` before the send), the
				// interrupt above would have landed while the fiber was suspended on `gate` -- an interruptible
				// point -- aborting the send after `remember` had already deleted alphaUri from the remembered
				// set: this assertion would then see zero publishes for alphaUri, not one.
				assert.deepStrictEqual(published(notifications), [{ uri: alphaUri, diagnostics: [] }]);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"(g) the same setup without an interrupt also yields exactly one [] for the cleared URI (positive control for (f))",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject({ okfVersion: "0.3" });
				const alphaPath = join(root, "okf", "modules", "alpha.md");
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const armed = yield* Ref.make(false);
				const started = yield* Deferred.make<void>();
				const gate = yield* Deferred.make<void>();
				// Never armed, so `sendNotification` never blocks: the same wiring as (f), minus the interrupt.
				const { transport, notifications } = makeBlockingTransport(alphaUri, armed, started, gate);
				const publisher = yield* makeRevalidatePublisher(transport, yield* makeDocumentMemory());
				const registry = yield* makeSessionRegistry({
					delay: "10 millis",
					maxWait: "10 seconds",
					onRevalidate: publisher.publish,
					onDispose: (handle) => publisher.clear(handle.bundleRoot),
				});
				yield* registry.setFolders([root]);

				const alphaOnDisk = yield* Effect.promise(() => readFile(alphaPath, "utf8"));
				const alphaBroken = BROKEN_LINK(alphaOnDisk);

				const handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* handle.session.open(alphaPath, alphaBroken, 1);
				yield* publisher.publish(handle, "full");
				assert.isTrue(published(notifications).some((p) => p.uri === alphaUri && p.diagnostics.length > 0));

				notifications.length = 0;
				yield* handle.session.change(alphaPath, alphaOnDisk, 2);
				yield* publisher.publish(handle, "full");

				assert.deepStrictEqual(published(notifications), [{ uri: alphaUri, diagnostics: [] }]);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);
	it.effect(
		"(f2) an interrupt landing while a root is cleared still sends every remembered URI its [] (discriminating: sends that can be interrupted drop the URIs after the one in flight)",
		() =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject({ okfVersion: "0.3" });
				const configPath = join(root, ".okfit.toml");
				yield* Effect.promise(async () =>
					writeFile(configPath, await readFile(OLD_CONFIG_VARIANT_PATH, "utf8"), "utf8"),
				);
				const alphaPath = join(root, "okf", "modules", "alpha.md");
				const betaPath = join(root, "okf", "modules", "beta.md");
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const betaUri = LspUri.fromPath(betaPath, URI_OPTIONS);
				const armed = yield* Ref.make(false);
				const started = yield* Deferred.make<void>();
				const gate = yield* Deferred.make<void>();
				const { transport, notifications } = makeBlockingTransport(alphaUri, armed, started, gate);
				const publisher = yield* makeRevalidatePublisher(transport, yield* makeDocumentMemory());
				const registry = yield* makeSessionRegistry({
					delay: "10 millis",
					maxWait: "10 seconds",
					onRevalidate: publisher.publish,
					onDispose: () => Effect.void,
				});
				yield* registry.setFolders([root]);
				const handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* publisher.publish(handle, "full");
				// Control: more than one file carries a finding, so more than one URI is remembered non-empty.
				const withFindings = [
					...new Set(
						published(notifications)
							.filter((p) => p.diagnostics.length > 0)
							.map((p) => p.uri),
					),
				].sort();
				assert.isAbove(withFindings.length, 1);
				assert.includeMembers(withFindings, [alphaUri, betaUri]);

				notifications.length = 0;
				yield* Ref.set(armed, true);
				const clearing = yield* Effect.forkChild(publisher.clear(handle.bundleRoot));
				yield* Deferred.await(started);
				const interrupting = yield* Effect.forkChild(Fiber.interrupt(clearing), { startImmediately: true });
				yield* Deferred.succeed(gate, undefined);
				yield* Fiber.join(interrupting);

				const cleared = published(notifications)
					.filter((p) => p.diagnostics.length === 0)
					.map((p) => p.uri)
					.sort();
				assert.deepStrictEqual(cleared, withFindings);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"(h) two folders sharing one bundle root: removing the outer folder clears nothing and a later edit still publishes; removing the last folder clears it (control)",
		() =>
			Effect.gen(function* () {
				const { root, registry, feature, notifications, alphaPath } = yield* setup((root) => [root, join(root, "okf")]);
				const alphaOnDisk = yield* Effect.promise(() => readFile(alphaPath, "utf8"));
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);

				// README.md is the outer folder's own document: outside the bundle, so ignored, but it resolves
				// that folder onto the shared root.
				yield* feature.onDocumentEvent({
					kind: "open",
					path: join(root, "README.md"),
					text: yield* Effect.promise(() => readFile(join(root, "README.md"), "utf8")),
					version: 1,
				});
				yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: BROKEN_LINK(alphaOnDisk), version: 1 });
				assert.strictEqual((yield* registry.sessions).length, 1);
				let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.isTrue(published(notifications).some((p) => p.uri === alphaUri && p.diagnostics.length > 0));

				notifications.length = 0;
				yield* registry.removeFolders([root]);
				assert.deepStrictEqual(published(notifications), []);

				// A different broken link: the diagnostics change, so the surviving session publishes them.
				const otherBroken = alphaOnDisk.replace("See [Beta](beta.md).", "See [Elsewhere](elsewhere.md).");
				yield* feature.onDocumentEvent({ kind: "change", path: alphaPath, text: otherBroken, version: 2 });
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				const afterEdit = published(notifications).filter((p) => p.uri === alphaUri);
				assert.strictEqual(afterEdit.length, 1);
				assert.isTrue((afterEdit[0]?.diagnostics.length ?? 0) > 0);

				notifications.length = 0;
				yield* registry.removeFolders([join(root, "okf")]);
				assert.deepStrictEqual(published(notifications), [{ uri: alphaUri, diagnostics: [] }]);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"(i) a config change with two folders sharing one bundle root revalidates it once, disposes nothing and publishes each changed file exactly once",
		() =>
			Effect.gen(function* () {
				const { root, registry, feature, notifications, disposed, revalidations, alphaPath, betaPath, configPath } =
					yield* setup((root) => [root, join(root, "okf")]);
				const baseConfig = yield* Effect.promise(() => readFile(configPath, "utf8"));
				const oldConfig = yield* Effect.promise(() => readFile(OLD_CONFIG_VARIANT_PATH, "utf8"));
				yield* Effect.promise(() => writeFile(configPath, oldConfig, "utf8"));
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const betaUri = LspUri.fromPath(betaPath, URI_OPTIONS);

				yield* feature.onDocumentEvent({
					kind: "open",
					path: join(root, "README.md"),
					text: yield* Effect.promise(() => readFile(join(root, "README.md"), "utf8")),
					version: 1,
				});
				for (const path of [alphaPath, betaPath]) {
					yield* feature.onDocumentEvent({
						kind: "open",
						path,
						text: yield* Effect.promise(() => readFile(path, "utf8")),
						version: 1,
					});
				}
				assert.strictEqual((yield* registry.sessions).length, 1);
				let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				const initial = published(notifications);
				assert.isTrue(
					initial.some((p) => p.uri === alphaUri && p.diagnostics.some((d) => d.code === "status-missing")),
				);
				assert.isTrue(initial.some((p) => p.uri === betaUri && p.diagnostics.some((d) => d.code === "status-missing")));

				notifications.length = 0;
				revalidations.length = 0;
				yield* Effect.promise(() => writeFile(configPath, baseConfig, "utf8"));
				yield* feature.onWatchedFiles([configPath]);
				assert.deepStrictEqual(disposed, []);
				assert.strictEqual((yield* registry.sessions).length, 1);
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;

				assert.deepStrictEqual(revalidations, ["full"]);
				const afterSwap = published(notifications);
				assert.deepStrictEqual(
					afterSwap.filter((p) => p.uri === alphaUri),
					[{ uri: alphaUri, diagnostics: [] }],
				);
				assert.deepStrictEqual(
					afterSwap.filter((p) => p.uri === betaUri),
					[{ uri: betaUri, diagnostics: [] }],
				);
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect(
		"(local) a change to the local config file installs a fresh handle and applies the override, with one revalidate and no clear",
		() =>
			Effect.gen(function* () {
				const { registry, feature, notifications, revalidations, entryChanged, alphaPath, root } = yield* setup();
				const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
				const localPath = join(root, ".okfit.local.toml");
				const alphaText = yield* Effect.promise(() => readFile(alphaPath, "utf8"));

				yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: alphaText, version: 1 });
				let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				// the base fixture config turns status_missing off: nothing is published for alpha.md
				assert.isFalse(published(notifications).some((p) => p.uri === alphaUri && p.diagnostics.length > 0));

				const before = handle;
				notifications.length = 0;
				revalidations.length = 0;
				yield* Effect.promise(() => writeFile(localPath, '[lint]\nstatus_missing = "warn"\n', "utf8"));
				yield* feature.onWatchedFiles([localPath]);
				handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
				assert.notStrictEqual(handle, before, "the local file event must install a fresh handle");
				assert.strictEqual(handle.scheduler, before.scheduler);
				assert.strictEqual(entryChanged.length, 1);
				yield* TestClock.adjust("20 millis");
				yield* handle.scheduler.settle;
				assert.deepStrictEqual(revalidations, ["full"]);
				assert.isTrue(
					published(notifications).some(
						(p) => p.uri === alphaUri && p.diagnostics.some((d) => d.code === "status-missing"),
					),
				);
				assert.isFalse(published(notifications).some((p) => p.diagnostics.length === 0));
			}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);
});

describe("a config file that never loaded, in a folder that serves a set", () => {
	/** The URI and codes of every publish, in order. */
	const codesOf = (notifications: ReadonlyArray<RecordedNotification>) =>
		published(notifications).map((p) => [p.uri, p.diagnostics.map((d) => d.code)]);

	it.effect("a new local file that does not parse is one config-invalid on it, and none on a document", () =>
		Effect.gen(function* () {
			const { registry, feature, notifications, alphaPath, root } = yield* setup();
			const alphaUri = LspUri.fromPath(alphaPath, URI_OPTIONS);
			const localPath = join(root, ".okfit.local.toml");
			const localUri = LspUri.fromPath(localPath, URI_OPTIONS);
			const alphaBroken = BROKEN_LINK(yield* Effect.promise(() => readFile(alphaPath, "utf8")));
			yield* feature.onDocumentEvent({ kind: "open", path: alphaPath, text: alphaBroken, version: 1 });
			let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.isTrue(
				published(notifications).some(
					(p) => p.uri === alphaUri && p.diagnostics.some((d) => d.code === "broken-links"),
				),
			);

			// The new file never had a good value, and its folder keeps serving: the file is where the user is told.
			notifications.length = 0;
			yield* Effect.promise(() => writeFile(localPath, "[lint\n", "utf8"));
			yield* feature.onWatchedFiles([localPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.deepStrictEqual(codesOf(notifications), [[localUri, ["config-invalid"]]]);
			const [first] = published(notifications);
			assert.strictEqual(first?.diagnostics[0]?.severity, 1);
			assert.strictEqual(first?.diagnostics[0]?.range?.start.line, 0);

			// Made valid: one empty publish for the file clears it, and nothing for a document.
			notifications.length = 0;
			yield* Effect.promise(() => writeFile(localPath, '[lint]\nstatus_missing = "off"\n', "utf8"));
			yield* feature.onWatchedFiles([localPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.deepStrictEqual(codesOf(notifications), [[localUri, []]]);
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect("a new local file that makes the set impossible is one config-invalid on it, cleared once fixed", () =>
		Effect.gen(function* () {
			const { registry, feature, notifications, alphaPath, root } = yield* setup(undefined, (dir) =>
				Effect.promise(async () => {
					await mkdir(join(dir, "other"));
					await writeFile(join(dir, "other", "okfit.toml"), '[bundle]\npath = "."\nprofile = "none"\n', "utf8");
					await writeFile(join(dir, "other", "index.md"), "# Other\n", "utf8");
					const base = await readFile(join(dir, ".okfit.toml"), "utf8");
					await writeFile(join(dir, ".okfit.toml"), `[bundle]\npath = "okf"\nname = "dup"\n\n${base}`, "utf8");
				}),
			);
			const localPath = join(root, ".okfit.local.toml");
			const localUri = LspUri.fromPath(localPath, URI_OPTIONS);
			yield* feature.onDocumentEvent({
				kind: "open",
				path: alphaPath,
				text: yield* Effect.promise(() => readFile(alphaPath, "utf8")),
				version: 1,
			});
			let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;

			notifications.length = 0;
			yield* Effect.promise(() => writeFile(localPath, '[bundles.dup]\npath = "other"\n', "utf8"));
			yield* feature.onWatchedFiles([localPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.deepStrictEqual(codesOf(notifications), [[localUri, ["config-invalid"]]]);

			notifications.length = 0;
			yield* Effect.promise(() => writeFile(localPath, '[lint]\nstatus_missing = "off"\n', "utf8"));
			yield* feature.onWatchedFiles([localPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.deepStrictEqual(codesOf(notifications), [[localUri, []]]);
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);

	it.effect("a higher-ranked project file that does not parse is one config-invalid on it", () =>
		Effect.gen(function* () {
			// The folder resolves over `okfit.toml`; `.okfit.toml` outranks it when it appears.
			const { registry, feature, notifications, alphaPath, root } = yield* setup(undefined, (dir) =>
				Effect.promise(async () => {
					const text = await readFile(join(dir, ".okfit.toml"), "utf8");
					await writeFile(join(dir, "okfit.toml"), text, "utf8");
					await rm(join(dir, ".okfit.toml"));
				}),
			);
			const higherPath = join(root, ".okfit.toml");
			const higherUri = LspUri.fromPath(higherPath, URI_OPTIONS);
			yield* feature.onDocumentEvent({
				kind: "open",
				path: alphaPath,
				text: yield* Effect.promise(() => readFile(alphaPath, "utf8")),
				version: 1,
			});
			let handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;

			notifications.length = 0;
			yield* Effect.promise(() => writeFile(higherPath, BROKEN_CONFIG, "utf8"));
			yield* feature.onWatchedFiles([higherPath]);
			handle = Option.getOrThrow(yield* registry.sessionFor(alphaPath));
			yield* TestClock.adjust("20 millis");
			yield* handle.scheduler.settle;
			assert.deepStrictEqual(codesOf(notifications), [[higherUri, ["config-invalid"]]]);
		}).pipe(Effect.scoped, Effect.provide(platform), guarded),
	);
});

describe("following a bundle set's changes", () => {
	const ORDERS = "mounts/notes/api/endpoints/orders.md";
	const API_CONFIG = "mounts/notes/api/okfit.toml";
	const referenceCodes = (p: { readonly diagnostics: ReadonlyArray<{ readonly code?: string | number }> }) =>
		p.diagnostics.map((d) => String(d.code)).filter((code) => code.startsWith("reference-"));
	/** A set harness whose server log is captured; `noChainFailure` then says no revalidate chain died. */
	const harness = Effect.suspend(() => {
		logs.lines.splice(0);
		return makeSetHarnessWith({ logger: logs.layer });
	});
	const noChainFailure = Effect.sync(() => assert.deepStrictEqual(chainFailures(logs.lines), []));
	const bundleChangedFor =
		(reason: string, h: { readonly uriOf: (relative: string) => string }, relative: string) =>
		(n: { readonly method: string; readonly params: unknown }) =>
			n.method === "okfit/bundleChanged" &&
			(n.params as { reason: string }).reason === reason &&
			(n.params as { rootUri: string }).rootUri === h.uriOf(relative);

	it.live(
		"deleting a mounted bundle releases its session",
		() =>
			Effect.gen(function* () {
				const h = yield* harness;
				yield* h.open("mounts/knowledge/infra/metrics/uptime.md");
				yield* h.open(ORDERS);
				yield* h.drainUntil((p) => referenceCodes(p).length > 0, "20 seconds");
				yield* Effect.promise(() => rm(join(h.root, "mounts/knowledge/infra"), { recursive: true, force: true }));
				yield* h.watch("mounts/knowledge/infra/okfit.toml");
				const dropped = yield* h.nextNotification(
					(n) =>
						n.method === "okfit/bundleChanged" &&
						(n.params as { rootUri: string; reason: string }).reason === "dropped" &&
						(n.params as { rootUri: string }).rootUri === h.uriOf("mounts/knowledge/infra"),
					"20 seconds",
				);
				assert.strictEqual(dropped.method, "okfit/bundleChanged");
				yield* noChainFailure;
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"dropping a reference from a mounted bundle's config changes its lint through the diff and drops no bundle",
		() =>
			Effect.gen(function* () {
				const h = yield* harness;
				yield* h.open(ORDERS);
				const first = yield* h.drainUntil((p) => referenceCodes(p).includes("reference-not-mounted"), "20 seconds");
				assert.strictEqual(first.uri, h.uriOf(ORDERS));
				const config = yield* Effect.promise(() => readFile(join(h.root, API_CONFIG), "utf8"));
				const without = config.replace(/\[references\.phantom\][^[]*/u, "");
				yield* Effect.promise(() => writeFile(join(h.root, API_CONFIG), without, "utf8"));
				yield* h.watch(API_CONFIG);
				// The lint moves through the diff: `phantom` is no longer declared, so its finding changes (it was
				// `reference-missing`, a declared reference whose directory is absent) while `elsewhere`, still declared
				// and still unmounted, keeps its own. Nothing is cleared in between.
				const after = yield* h.drainUntil(
					(p) => p.uri === h.uriOf(ORDERS) && referenceCodes(p).includes("reference-undeclared"),
					"20 seconds",
				);
				assert.isTrue(referenceCodes(after).includes("reference-not-mounted"));
				assert.isFalse(after.diagnostics.some((d) => d.message.includes("was not checked: the directory")));
				// A config change is a revalidate of the root, never a drop: nothing is disposed, so nothing is dropped.
				yield* h.nextNotification(bundleChangedFor("revalidated", h, "mounts/notes/api"), "5 seconds");
				const droppedApi = yield* Effect.flip(
					h.nextNotification(bundleChangedFor("dropped", h, "mounts/notes/api"), "500 millis"),
				);
				assert.strictEqual(droppedApi, "no notification");
				const droppedOkf = yield* Effect.flip(h.nextNotification(bundleChangedFor("dropped", h, "okf"), "500 millis"));
				assert.strictEqual(droppedOkf, "no notification");
				yield* noChainFailure;
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"a mounted bundle's rejected config publishes bundle-config-invalid and its documents keep their diagnostics",
		() =>
			Effect.gen(function* () {
				const h = yield* harness;
				yield* h.open(ORDERS);
				yield* h.drainUntil((p) => referenceCodes(p).includes("reference-not-mounted"), "20 seconds");
				// The first load's notification is consumed, so the one awaited below is the watch's own revalidate.
				yield* h.loaded("mounts/notes/api");
				// What is queued so far is not evidence of the revalidate the watch below is awaited for: drain it, so only
				// the watch's own revalidate can satisfy the `revalidated` assertion further down.
				yield* Effect.flip(h.nextNotification(() => false, "1 second"));
				yield* Effect.promise(() => writeFile(join(h.root, API_CONFIG), BROKEN_CONFIG, "utf8"));
				yield* h.watch(API_CONFIG);
				const seen: Array<Published> = [];
				const rejection = yield* h.drainUntil((p) => {
					seen.push(p);
					return p.uri === h.uriOf(API_CONFIG);
				}, "20 seconds");
				assert.deepStrictEqual(
					rejection.diagnostics.map((d) => [d.code, d.severity]),
					[["bundle-config-invalid", 1]],
				);
				// Give the revalidate the event scheduled time to run, then look at everything that was published meanwhile.
				yield* Effect.sleep("1 second");
				seen.push(...(yield* h.drainPublished));
				// The revalidate the event scheduled ran (the filter below is vacuous without it) and its chain did not die.
				yield* h.nextNotification(bundleChangedFor("revalidated", h, "mounts/notes/api"), "5 seconds");
				yield* noChainFailure;
				// The bundle keeps validating by its last good config: its document is never cleared.
				assert.deepStrictEqual(
					seen.filter((p) => p.uri === h.uriOf(ORDERS) && !referenceCodes(p).includes("reference-not-mounted")),
					[],
				);
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"a mounted bundle's rejected config is shown at the severity the consumer configures, and follows it",
		() =>
			Effect.gen(function* () {
				const CONSUMER = ".config/okfit.toml";
				const h = yield* harness;
				const good = yield* h.read(CONSUMER);
				const configure = (level: string) =>
					Effect.promise(() =>
						writeFile(join(h.root, CONSUMER), `${good}\n[lint]\nbundle_config_invalid = "${level}"\n`, "utf8"),
					).pipe(Effect.andThen(h.watch(CONSUMER)));
				const onApi = (p: Published) => p.uri === h.uriOf(API_CONFIG);
				const shown = (p: Published) => p.diagnostics.map((d) => [d.code, d.severity]);
				yield* h.open(ORDERS);
				yield* h.loaded("mounts/notes/api");
				yield* configure("off");
				yield* h.nextNotification(bundleChangedFor("revalidated", h, "mounts/notes/api"), "20 seconds");
				yield* Effect.flip(h.nextNotification(() => false, "1 second"));
				yield* h.drainPublished;

				yield* Effect.promise(() => writeFile(join(h.root, API_CONFIG), BROKEN_CONFIG, "utf8"));
				yield* h.watch(API_CONFIG);
				yield* Effect.sleep("1 second");
				assert.deepStrictEqual((yield* h.drainPublished).filter(onApi), []);

				// Positive control: the edit was seen, and the consumer's config alone brings the finding out.
				yield* configure("warn");
				assert.deepStrictEqual(shown(yield* h.drainUntil(onApi, "20 seconds")), [["bundle-config-invalid", 2]]);
				yield* configure("off");
				assert.deepStrictEqual(shown(yield* h.drainUntil(onApi, "20 seconds")), []);
				yield* noChainFailure;
			}).pipe(Effect.scoped),
		30_000,
	);

	it.live(
		"a command that finds a bundle's entry changed keeps its open buffers validated and clears nothing",
		() =>
			Effect.gen(function* () {
				const INFRA = "mounts/knowledge/infra/decisions/shared.md";
				const h = yield* harness;
				yield* h.open(INFRA);
				yield* h.loaded("mounts/knowledge/infra");
				// An unsaved buffer with a dangling link: only the window's overlay has it, the disk does not.
				const unsaved = `${yield* h.read(INFRA)}\nSee [Nowhere](nowhere.md).\n`;
				yield* notify(h.client, "textDocument/didChange", {
					textDocument: { uri: h.uriOf(INFRA), version: 2 },
					contentChanges: [{ text: unsaved }],
				});
				const isBroken = (p: Published) =>
					p.uri === h.uriOf(INFRA) && p.diagnostics.some((d) => d.code === "broken-links");
				yield* h.drainUntil(isBroken, "20 seconds");
				// What is queued so far is not evidence of the revalidate the save below is awaited for.
				yield* Effect.flip(h.nextNotification(() => false, "1 second"));
				// The access changes on disk with no watched-file event; the next command resolves the set and sees it.
				const config = yield* h.read(".config/okfit.toml");
				yield* Effect.promise(() =>
					writeFile(join(h.root, ".config/okfit.toml"), config.replace('access = "read"', 'access = "read-write"')),
				);
				yield* Effect.exit(
					Effect.tryPromise(() =>
						h.client.sendRequest("workspace/executeCommand", {
							command: "okfit.lsp.setStatus",
							arguments: [h.uriOf("mounts/notes/broken/x.md"), "draft"],
						}),
					),
				);
				// A save is a full revalidate over the fresh handle: the unsaved buffer is still what is validated, so the
				// dangling link stays and nothing is cleared (a handle that had lost the buffer would publish [] here).
				yield* notify(h.client, "textDocument/didSave", { textDocument: { uri: h.uriOf(INFRA) } });
				yield* Effect.sleep("1 second");
				const afterwards = yield* h.drainPublished;
				// A revalidate of the bundle ran after the command (the filter below is vacuous without it) and no chain died.
				yield* h.nextNotification(bundleChangedFor("revalidated", h, "mounts/knowledge/infra"), "5 seconds");
				yield* noChainFailure;
				assert.deepStrictEqual(
					afterwards.filter((p) => p.uri === h.uriOf(INFRA) && p.diagnostics.length === 0),
					[],
				);
			}).pipe(Effect.scoped),
		30_000,
	);
});
