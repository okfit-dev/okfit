/**
 * @module-tag e2e
 */

// `okfit-lsp` exports its spans over OTLP when the standard `OTEL_*` variables ask for it, and is unchanged otherwise.
// Each test spawns the built bin against the kit's loopback `OtlpCollector` (`@effected/plugin/testing`) and reads the
// spans it kept, with the resource, kind and times the kit reads from each.
//
// Every delivery assertion sets `OTEL_BSP_SCHEDULE_DELAY` to ten minutes, so the periodic export cannot have fired: a
// span that reached the collector was sent by a flush, here the release of the telemetry layer when the session ends
// (`shutdown` then `exit`, or stdin closing).
//
// The child's environment is what `spawnLsp` is given and nothing else: `ChildProcess.make` is never given
// `extendEnv`, and the sandbox's `env` names only PATH, HOME, XDG_* and NO_COLOR, so an `OTEL_*` or `OKFIT_TRACE_LEVEL`
// exported in the shell that runs the suite is not inherited. Only what a test passes reaches the bin.

import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import type { OtlpExportedSpan } from "@effected/plugin/testing";
import { OtlpCollector } from "@effected/plugin/testing";
import { Effect } from "effect";
import { TelemetryPlatform } from "./utils/collector.js";
import { LSP_BIN, spawnLsp } from "./utils/lspBin.js";
import { makeSandbox } from "./utils/sandbox.js";
import {
	changeAndWaitForDiagnostics,
	exitWithoutShutdown,
	exitedWithin,
	nowNanos,
	openAndWaitForDiagnostics,
	runOneSession,
	shutDown,
	start,
} from "./utils/session.js";

const LOAD_OBSERVER = pathToFileURL(resolve(import.meta.dirname, "utils", "loadObserver.mjs")).href;
const BUILT_MAIN = pathToFileURL(resolve(dirname(LSP_BIN), "..", "main.js")).href;
/** The exporter's file, which the bundler names with a hash: the one `main.js` imports when an endpoint is set. */
const BUILT_TELEMETRY = new URL(
	/import\("(\.\/telemetry-[^"]+\.js)"\)/.exec(readFileSync(new URL(BUILT_MAIN), "utf8"))?.[1] ??
		"./no-exporter-import.js",
	BUILT_MAIN,
).href;

/** The version the built server reports as `service.version`: the package's own, which the build stamps into `version.ts`. */
const PACKAGE_VERSION = (
	JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "..", "package.json"), "utf8")) as {
		readonly version: string;
	}
).version;

/** The span a revalidate opens: the window engine opens none of its own, so it is the engine's dispatch of the step. */
const SESSION_SPAN = "Engine.dispatch";

/** The kit's spans for one message: `LspTrace.request` and `LspTrace.notification`, each carrying the method alone. */
const REQUEST_SPAN = "effected.lsp.LspTrace.request";
const NOTIFICATION_SPAN = "effected.lsp.LspTrace.notification";
const METHOD_KEY = "effected.lsp.method";

/**
 * The kit's span for one config file read. It is opened at `Debug`, so it is sampled at core's default level (`All`) and
 * left out once `OKFIT_TRACE_LEVEL` is `info` or above.
 */
const CONFIG_READ_SPAN = "effected.files.AtomicFile.readFileStringOption";

/**
 * The server's startup line, which it writes on every run, telemetry or not. A test that holds stderr to "nothing
 * else" filters it out first.
 */
const STARTUP_LINE = /^\[[\d:.]+\] INFO \(#\d+\): okfit-lsp \S+$/;

/** What the server logs of a bundle where the scanner has no build (macOS), telemetry or not. */
const NOT_CHECKED = "Not checked for secrets (Betterleaks has no build for this platform)";

/** Every stderr line but the startup line and {@link NOT_CHECKED}. */
const otherStderrLines = (stderr: string): ReadonlyArray<string> =>
	stderr.split("\n").filter((line) => line !== "" && !STARTUP_LINE.test(line) && !line.includes(NOT_CHECKED));

/** A loopback collector for the test's scope. */
const collector = OtlpCollector.make;

/** A temporary directory for the test's scope. */
const scopedTempDir = Effect.acquireRelease(
	Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-lsp-loads-"))),
	(dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

/** The environment that turns the OTLP traces exporter on, with a batch delay that never fires inside a test. */
const exportTo = (url: string): Record<string, string> => ({
	OTEL_EXPORTER_OTLP_ENDPOINT: url,
	OTEL_TRACES_EXPORTER: "otlp",
	OTEL_BSP_SCHEDULE_DELAY: "600000",
});

/** A collector, a sandbox and a server exporting to it, with `extra` added to the server's environment. */
const exporting = (extra: Record<string, string> = {}) =>
	Effect.gen(function* () {
		const started = yield* collector;
		const sandbox = yield* makeSandbox();
		const server = yield* spawnLsp({ ...sandbox.env, ...exportTo(started.endpoint), ...extra });
		return { started, sandbox, server };
	});

/** The names of the spans in `spans`, in arrival order. */
const namesOf = (spans: ReadonlyArray<OtlpExportedSpan>): ReadonlyArray<string> => spans.map((span) => span.name);

describe("okfit-lsp telemetry", () => {
	// Catches: a telemetry layer that is never provided under the server (no spans at all), a wrong service name, and a
	// release that does not drain the exporter on `exit` (the 10-minute batch delay means nothing else would send them).
	it.live("exports a session's spans", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting();
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			const spans = yield* started.spans;
			assert.include(namesOf(spans), SESSION_SPAN);
			assert.include(namesOf(spans), "Validate.run");
			// The config read is a `Debug` span, sampled at the default level.
			assert.include(namesOf(spans), CONFIG_READ_SPAN);
			assert.isTrue(spans.every((span) => span.resource["service.name"] === "okfit-lsp"));
			assert.isTrue(spans.every((span) => span.resource["service.version"] === PACKAGE_VERSION));
			yield* server.assertOnlyFrames;
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: spans lost when stdin closes with no `exit` frame, the other normal end `LspStdio.teardown` handles.
	it.live("exports a session's spans when the client closes stdin instead of sending exit", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting();
			yield* start(server, sandbox);
			yield* openAndWaitForDiagnostics(server, sandbox);
			yield* server.send({ jsonrpc: "2.0", id: 2, method: "shutdown", params: null });
			yield* server.readUntilResponse(2);
			yield* server.closeStdin;
			assert.strictEqual(yield* exitedWithin(server), 0);
			assert.include(namesOf(yield* started.spans), SESSION_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: spans lost on the one abnormal end the protocol defines, `exit` with no `shutdown` before it: the server
	// answers with exit code 1 (`LspStdio` maps it), and the layer is still released, so the session's spans arrive.
	it.live("exports a session's spans when the client sends exit without shutdown, and the exit code is 1", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting();
			yield* start(server, sandbox);
			yield* openAndWaitForDiagnostics(server, sandbox);
			assert.strictEqual(yield* exitWithoutShutdown(server), 1);
			assert.include(namesOf(yield* started.spans), SESSION_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: the exporter's own log lines reaching stdout, the LSP wire, where a client reads them as a corrupt frame
	// (a layer built outside the server's launch is not under `LogToStderr` unless the helper provides it). The collector
	// is down and the batch delay is short, so the exporter fails while the server runs.
	it.live("the wire stays clean with an unreachable collector", () =>
		Effect.gen(function* () {
			const down = yield* OtlpCollector.refusingEndpoint();
			const sandbox = yield* makeSandbox();
			const server = yield* spawnLsp({ ...sandbox.env, ...exportTo(down), OTEL_BSP_SCHEDULE_DELAY: "100" });
			yield* start(server, sandbox);
			yield* openAndWaitForDiagnostics(server, sandbox);
			// "Disabling exporter" is core's own wording for a failed export: the wait is for it, and the
			// invariant below does not depend on it. A reworded line times this wait out, and says so.
			const stderr = yield* server.stderrUntil((text) => text.includes("Disabling exporter"), {
				timeout: "10 seconds",
			});
			assert.include(stderr, "Disabling exporter");
			assert.strictEqual(yield* shutDown(server), 0);
			// The invariant: every byte of stdout is a frame, and the exporter's complaint went to stderr.
			yield* server.assertOnlyFrames;
			assert.isAbove(otherStderrLines(yield* server.stderrFinal).length, 0);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// A guard exit has nothing to flush from this bin: the policy is `exitBeforeConnect`, so a crash once serving is
	// only logged and runs no hook, and no span ends before the server connects (the first span of a session starts
	// after `initialize` is answered: `serve` runs after `markConnected`, and nothing before it opens a span). A crash
	// test cannot show a flush that has nothing to send, so none is written. The wiring is held anyway:
	// `boundaries.test.ts` fails when `guard.useBeforeExit(telemetry.beforeExit)` leaves `main.ts` or moves after the
	// server starts.

	// Catches: the exit hanging on telemetry, or an export from a server that never started. A guard exit before `load`
	// runs exits 1 at once: `beforeExit` is registered inside `load`, so a crash before it flushes nothing, and there is
	// no telemetry layer built yet either.
	it.live("a guard exit before load exits 1 at once and exports nothing", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting({ OKFIT_LSP_TEST_INJECT_CRASH: "load:uncaughtException" });
			assert.strictEqual(yield* exitedWithin(server), 1);
			const stderr = yield* server.stderrFinal;
			assert.include(stderr, "okfit-lsp: uncaughtException");
			assert.notInclude(stderr, "beforeExit");
			assert.strictEqual((yield* server.stdoutFinal).length, 0);
			assert.deepStrictEqual(yield* started.requests, []);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: a crash the guard only logs being treated as an exit (a server that stopped), or the spans being lost
	// across it. The package's own `injectCrash` at `signal` is the hook for that path: the crash is raised when `SIGUSR2`
	// arrives, so the test sends it once the first revalidate's diagnostics have been published and its spans have ended.
	// Under `exitBeforeConnect` it only logs, and the hook does not run after connect: nothing is flushed, the server keeps
	// serving, and the spans of work done before and after the crash ship at exit. POSIX only: Windows has no `SIGUSR2`.
	it.live.skipIf(process.platform === "win32")(
		"a crash the guard only logs does not stop the server, and the spans still ship at exit",
		() =>
			Effect.gen(function* () {
				const { started, sandbox, server } = yield* exporting({
					OKFIT_LSP_TEST_INJECT_CRASH: "signal:uncaughtException",
				});
				yield* start(server, sandbox);
				yield* openAndWaitForDiagnostics(server, sandbox);
				process.kill(server.pid, "SIGUSR2");
				yield* server.stderrUntil((text) => text.includes("[injected]"), { timeout: "10 seconds" });
				// The crash was reported and nothing was flushed: the batch delay is ten minutes and no hook ran.
				assert.deepStrictEqual(yield* started.requests, []);
				// The server still answers.
				assert.strictEqual(yield* shutDown(server), 0);
				assert.include(namesOf(yield* started.spans), SESSION_SPAN);
			}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: telemetry that is imported without an endpoint (a gate removed from `main.ts`), or that needs one to boot.
	// A preload records every module the child loads, so "never loaded" is observed, not inferred from silence.
	it.live("imports nothing without an endpoint", () =>
		Effect.gen(function* () {
			const started = yield* collector;
			const logDir = yield* scopedTempDir;
			const sandbox = yield* makeSandbox();
			const loaded = (env: Record<string, string>, name: string) =>
				Effect.gen(function* () {
					const log = join(logDir, `${name}.log`);
					const server = yield* spawnLsp({ ...sandbox.env, ...env, OKFIT_TEST_LOAD_LOG: log }, [], [LOAD_OBSERVER]);
					// The server answers: a missing exporter is not a missing server.
					assert.strictEqual(yield* runOneSession(server, sandbox), 0);
					return (yield* Effect.promise(() => readFile(log, "utf8"))).split("\n");
				}).pipe(Effect.scoped);

			// The cases that must not load it: nothing set, an exporter named but no endpoint, a blank endpoint, an
			// endpoint with the SDK disabled.
			const absent: ReadonlyArray<Record<string, string>> = [
				{},
				{ OTEL_TRACES_EXPORTER: "otlp" },
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "   ", OTEL_TRACES_EXPORTER: "otlp" },
				{ ...exportTo(started.endpoint), OTEL_SDK_DISABLED: "true" },
			];
			for (const [index, env] of absent.entries()) {
				const urls = yield* loaded(env, `absent-${index}`);
				// The observer saw the server: it loaded, so a missing telemetry.js is a real absence.
				assert.include(urls, BUILT_MAIN, JSON.stringify(Object.keys(env)));
				assert.notInclude(urls, BUILT_TELEMETRY, JSON.stringify(Object.keys(env)));
			}
			assert.deepStrictEqual(yield* started.requests, []);

			// The positive control: an endpoint loads it, whether or not a signal exporter is named.
			const present: ReadonlyArray<Record<string, string>> = [
				{ OTEL_EXPORTER_OTLP_ENDPOINT: started.endpoint },
				exportTo(started.endpoint),
			];
			for (const [index, env] of present.entries()) {
				const urls = yield* loaded(env, `present-${index}`);
				assert.include(urls, BUILT_MAIN, JSON.stringify(Object.keys(env)));
				assert.include(urls, BUILT_TELEMETRY, JSON.stringify(Object.keys(env)));
			}
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: an endpoint alone exporting (a hard-wired exporter, `OTEL_TRACES_EXPORTER` ignored): the server answers as
	// before and sends nothing.
	it.live("sends nothing when an endpoint is set but OTEL_TRACES_EXPORTER is not", () =>
		Effect.gen(function* () {
			const started = yield* collector;
			const sandbox = yield* makeSandbox();
			const server = yield* spawnLsp({ ...sandbox.env, OTEL_EXPORTER_OTLP_ENDPOINT: started.endpoint });
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			assert.deepStrictEqual(otherStderrLines(yield* server.stderrFinal), []);
			assert.deepStrictEqual(yield* started.requests, []);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: a server that writes where it did not before when no `OTEL_*` variable is set.
	it.live("behaves as before with no OTEL_* variable set", () =>
		Effect.gen(function* () {
			const sandbox = yield* makeSandbox();
			const server = yield* spawnLsp(sandbox.env);
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			yield* server.assertOnlyFrames;
			assert.deepStrictEqual(otherStderrLines(yield* server.stderrFinal), []);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// An observability typo must not stop the server, and stdout is the LSP wire: the exporter fails to build (core reads
	// the variables with `Config` and dies), the server serves without telemetry, and stderr gets one line that names the
	// variable and never its value. The line goes to stderr only: the client is sent no `window/logMessage` or
	// `window/showMessage` for it, which `assertOnlyFrames` plus the exact message list below hold.
	for (const [variable, value] of [
		["OTEL_EXPORTER_OTLP_ENDPOINT", "not a url SECRET"],
		["OTEL_BSP_SCHEDULE_DELAY", "not-a-number-SECRET"],
		["OTEL_SDK_DISABLED", "maybe-SECRET"],
	] as const) {
		it.live(`a malformed ${variable} turns telemetry off and the server serves normally`, () =>
			Effect.gen(function* () {
				const { started, sandbox, server } = yield* exporting({ [variable]: value });
				// `initialize`, one `didOpen` with its diagnostics and `shutdown` are all answered.
				assert.strictEqual(yield* runOneSession(server, sandbox), 0);
				const frames = yield* server.assertOnlyFrames;
				assert.isFalse(frames.some((frame) => frame.method === "window/logMessage"));
				assert.isFalse(frames.some((frame) => frame.method === "window/showMessage"));
				const stderr = yield* server.stderrFinal;
				assert.deepStrictEqual(otherStderrLines(stderr), [`okfit: telemetry is off: ${variable} is not valid`]);
				assert.notInclude(stderr, "SECRET");
				assert.deepStrictEqual(yield* started.requests, []);
			}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
		);
	}

	// What the server exports for one session (`initialize`, `initialized`, one `didOpen`, one `didChange`, `shutdown`,
	// `exit`), and how it nests. Each message the server answers or acts on is one kit span (`@effected/lsp`'s
	// `LspTrace`): a request is `effected.lsp.LspTrace.request`, a notification `effected.lsp.LspTrace.notification`,
	// and the method is its only attribute. A notification's span covers the work it causes, not its receipt, so the
	// `Engine.dispatch` that resolves the folder on `didOpen` is its child. Three messages open none: `didChange` (a
	// keystroke adds no root), `exit` and the transport's own input-ended sentinel. A debounced revalidate coalesces
	// several messages and has no single cause, so its `Engine.dispatch` is a root whichever message scheduled it. The
	// roots are therefore exactly:
	//   1. `initialize` (request);
	//   2. `initialized` (notification), and 3. `textDocument/didOpen` (notification), in either order: the two are sent
	//      back to back and run on fibers of their own;
	//   4. the bundle step of the `didOpen` full revalidate (a root), which answers from the folder resolution of the
	//      `didOpen` and makes none of its own;
	//   5. the `didChange` edit revalidate's bundle step (a root);
	//   6. `shutdown` (request).
	// The one other `Engine.dispatch`, the folder resolution `didOpen` itself makes (`FolderAdded`: it reads the config
	// files), is a child of the `didOpen` span. A span that lives as long as the server is the failure this guards: it
	// ends only when the layer is released, so its children would name a parent that had not ended, or it would arrive
	// as a root that began before the server answered `initialize` and ended after the client asked for `shutdown`. So
	// every parent is an exported span, and no root brackets the session: the session runs from the answer to
	// `initialize` to the moment `shutdown` is sent, and a root brackets it when it began at or before the first and
	// ended at or after the second, give or take `SLACK_NANOS` for the two processes' clocks (the exporter's and this
	// test's agree to within about a millisecond; the slack only widens what is flagged).
	it.live("exports the session's spans nested under their own roots, and no root span brackets the session", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting();
			const sessionStart = yield* start(server, sandbox);
			const document = yield* openAndWaitForDiagnostics(server, sandbox);
			yield* changeAndWaitForDiagnostics(server, document, "\n[Delta](delta.md)\n");
			const shutdownSent = nowNanos();
			assert.strictEqual(yield* shutDown(server), 0);

			const spans = yield* started.spans;
			const byId = new Map(spans.map((span) => [span.spanId, span]));
			for (const span of spans) {
				if (span.parentSpanId !== undefined) {
					assert.isTrue(byId.has(span.parentSpanId), `${span.name} names a parent that never ended`);
				}
			}
			const roots = spans.filter((span) => span.parentSpanId === undefined);
			assert.isAbove(roots.length, 0);
			// The exact set of root names: a new root cannot appear unnoticed.
			assert.deepStrictEqual(
				[...new Set(namesOf(roots))].sort(),
				[SESSION_SPAN, NOTIFICATION_SPAN, REQUEST_SPAN].sort(),
			);
			const SLACK_NANOS = 20_000_000n;
			for (const root of roots) {
				const brackets =
					root.startTimeUnixNano <= sessionStart + SLACK_NANOS && root.endTimeUnixNano >= shutdownSent - SLACK_NANOS;
				assert.isFalse(brackets, `root ${root.name} lives as long as the session`);
			}
			const byStart = [...roots].sort((first, second) => (first.startTimeUnixNano < second.startTimeUnixNano ? -1 : 1));
			const label = (span: OtlpExportedSpan): string =>
				span.name === SESSION_SPAN
					? SESSION_SPAN
					: `${span.name === REQUEST_SPAN ? "request" : "notification"} ${String(span.attributes[METHOD_KEY])}`;
			const labels = byStart.map(label);
			// Six roots, and no `didChange` or `exit` span among them.
			assert.strictEqual(labels.length, 6, labels.join(", "));
			assert.strictEqual(labels[0], "request initialize");
			assert.deepStrictEqual(
				new Set(labels.slice(1, 3)),
				new Set(["notification initialized", "notification textDocument/didOpen"]),
			);
			assert.deepStrictEqual(labels.slice(3), [SESSION_SPAN, SESSION_SPAN, "request shutdown"]);
			assert.isFalse(spans.some((span) => span.attributes[METHOD_KEY] === "textDocument/didChange"));
			assert.isFalse(spans.some((span) => span.attributes[METHOD_KEY] === "exit"));
			// A message span holds its method and nothing else: no params, no request id, no error.
			const messages = spans.filter((span) => span.name === REQUEST_SPAN || span.name === NOTIFICATION_SPAN);
			assert.strictEqual(messages.length, 4);
			for (const message of messages) assert.deepStrictEqual(Object.keys(message.attributes), [METHOD_KEY]);
			// A message span is the kit's `server` kind (the exporter's code 2) and does not end failed (status code 2).
			for (const message of messages) {
				assert.strictEqual(message.kind, "server", label(message));
				assert.notStrictEqual(message.status.code, 2, label(message));
			}
			// The two dispatches that are roots are the debounced revalidates, in the order they start; each is a root
			// because no message causes it alone. The `Engine.dispatch` under `didOpen` is the third, and a child.
			const dispatchRoots = byStart.filter((root) => root.name === SESSION_SPAN);
			const childrenOf = (root: OtlpExportedSpan) =>
				new Set(spans.filter((span) => span.parentSpanId === root.spanId).map((span) => span.name));
			assert.deepStrictEqual(
				dispatchRoots.map((root) => [
					root.attributes["okfit.tier"],
					root.attributes["okfit.changes.count"],
					root.attributes["okfit.bundles.count"],
					childrenOf(root).has("BundleSet.resolve"),
					childrenOf(root).has("Engine.bundleStep"),
				]),
				[
					["full", 0, 1, false, true],
					["edit", 0, 1, false, true],
				],
			);
			const didOpen = byStart.find((root) => label(root) === "notification textDocument/didOpen");
			if (didOpen === undefined) return assert.fail("no didOpen span");
			const underDidOpen = spans.filter((span) => span.parentSpanId === didOpen.spanId);
			assert.deepStrictEqual(namesOf(underDidOpen), [SESSION_SPAN]);
			assert.deepStrictEqual(
				[
					underDidOpen[0]?.attributes["okfit.tier"],
					underDidOpen[0]?.attributes["okfit.changes.count"],
					underDidOpen[0]?.attributes["okfit.bundles.count"],
				],
				["edit", 1, 0],
			);
			// Nothing but the three messages that cause work has a child: `initialize`, `initialized` and `shutdown`
			// answer without opening a span, and the `didChange` has no span to hold one.
			const withChildren = byStart.filter((root) => root.name !== SESSION_SPAN && childrenOf(root).size > 0).map(label);
			assert.deepStrictEqual(withChildren, ["notification textDocument/didOpen"]);
			// The root that ends last is the `shutdown` request: a long-lived root opened lazily after the `initialize`
			// answer does not bracket the session by the check above, since it began after it, but it would end only when
			// the layer is released, which is after the `shutdown` span. This reads the exporter's clock alone, and depends
			// on this script ending with `shutdown`.
			const lastEnding = roots.reduce((latest, root) =>
				root.endTimeUnixNano > latest.endTimeUnixNano ? root : latest,
			);
			assert.strictEqual(label(lastEnding), "request shutdown", `root ${lastEnding.name} ends after the shutdown`);
			/** Each ancestor of `span`, nearest first, named as `label` names a message span and by its own name otherwise. */
			const ancestorChain = (span: OtlpExportedSpan): ReadonlyArray<string> => {
				const parent = span.parentSpanId === undefined ? undefined : byId.get(span.parentSpanId);
				if (parent === undefined) return [];
				const named = parent.name === REQUEST_SPAN || parent.name === NOTIFICATION_SPAN ? label(parent) : parent.name;
				return [named, ...ancestorChain(parent)];
			};
			const byStartTime = (found: ReadonlyArray<OtlpExportedSpan>) =>
				[...found].sort((first, second) => (first.startTimeUnixNano < second.startTimeUnixNano ? -1 : 1));
			const DID_OPEN = "notification textDocument/didOpen";
			const runs = spans.filter((span) => span.name === "Validate.run");
			assert.strictEqual(runs.length, 2);
			for (const run of runs) assert.deepStrictEqual(ancestorChain(run), ["Engine.bundleStep", SESSION_SPAN]);
			// A set resolves only inside an `Engine.dispatch`: the folder resolution under `didOpen` (a child of that
			// message's span), once, since the full revalidate it schedules answers from it.
			const resolves = byStartTime(spans.filter((span) => span.name === "BundleSet.resolve"));
			assert.deepStrictEqual(resolves.map(ancestorChain), [[SESSION_SPAN, DID_OPEN]]);
			// A config file the engine reads is one kit span with no attributes (opened at `Debug`, so sampled here at the
			// default level), under the dispatch that resolved the folder: the one under `didOpen`, which sits under that
			// message's span.
			const reads = spans.filter((span) => span.name === CONFIG_READ_SPAN);
			assert.isAbove(reads.length, 0);
			for (const read of reads) {
				assert.deepStrictEqual(read.attributes, {});
				assert.deepStrictEqual(ancestorChain(read), [SESSION_SPAN, DID_OPEN]);
			}
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: okfit's own spans recording a document's text, its URI, a workspace folder's name or an absolute path:
	// buffer text or a path would leave the machine on okfit's account. The buffer (at `didOpen` and again at
	// `didChange`) and the workspace folder's name each carry a sentinel, and the sandbox path carries one too. No span of
	// okfit's own holds any of them, and each is named and keyed to a shape. Kit spans (`effected.*`) are held to neither:
	// the git spans carry the repository path, an accepted limit, and the presence assertion keeps the exclusion visible.
	it.live("records no document text, URI, folder name or path on okfit's own spans", () =>
		Effect.gen(function* () {
			const started = yield* collector;
			const sandbox = yield* makeSandbox("okfit-lsp-PATHSENTINEL-");
			const server = yield* spawnLsp({ ...sandbox.env, ...exportTo(started.endpoint) });
			yield* start(server, sandbox, "FOLDERSENTINEL");
			const document = yield* openAndWaitForDiagnostics(server, sandbox, "\nBUFFERSENTINEL\n");
			yield* changeAndWaitForDiagnostics(server, document, "\n[CHANGESENTINEL](delta.md)\n");
			assert.strictEqual(yield* shutDown(server), 0);

			const spans = yield* started.spans;
			assert.isTrue(spans.some((span) => span.name.startsWith("effected.")));
			// Every span of okfit's own, whole (events and links included): none holds a sentinel. Kit spans are left out.
			const ownRaw = JSON.stringify(spans.filter((span) => !span.name.startsWith("effected.")).map((span) => span.raw));
			for (const sentinel of ["BUFFERSENTINEL", "CHANGESENTINEL", "FOLDERSENTINEL", "PATHSENTINEL"]) {
				assert.notInclude(ownRaw, sentinel);
			}
			// The same text holds each span's status and events, so no sandbox path is there either. This is a session
			// that succeeds: a span that fails exports the error's tag and no message (see the CLI suite).
			assert.notInclude(ownRaw, sandbox.cwd);
			// An okfit span is named `Module.operation`, and records only `okfit.*` keys (counts here).
			const okfitSpans = spans.filter((span) => !span.name.startsWith("effected."));
			assert.isAbove(okfitSpans.length, 0);
			const looksLikeAPath = /^(?:\/|[A-Za-z]:[\\/]|file:)/;
			for (const span of okfitSpans) {
				assert.match(span.name, /^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/);
				for (const [key, value] of Object.entries(span.attributes)) {
					assert.match(key, /^okfit(?:\.[a-z][a-z0-9_]*)+$/, `${span.name} records ${key}`);
					assert.isFalse(looksLikeAPath.test(String(value)), `${span.name} records a path or URI in ${key}`);
					assert.notInclude(String(value), sandbox.cwd, `${span.name} records the sandbox path in ${key}`);
				}
			}
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: log export putting anything but frames on stdout, or the startup line not reaching the collector as a log
	// record. It does not catch the unfixed logger wiring: the startup line is a plain string, which Effect's default
	// logger and the server's print as the same text, so this test is green with and without the server's logger beneath
	// the exporter. That wiring is held by `__test__/telemetryLogger.test.ts`, which fails on it.
	it.live("exporting logs keeps the stderr line and the wire, and the collector receives the line", () =>
		Effect.gen(function* () {
			const shape = (line: string) => line.replace(/^\[[\d:.]+\]/, "[time]").replace(/\(#\d+\)/, "(#id)");
			const linesOf = (stderr: string) =>
				stderr.split("\n").filter((line) => line !== "" && !line.includes(NOT_CHECKED));

			const plainSandbox = yield* makeSandbox();
			const plain = yield* spawnLsp(plainSandbox.env);
			assert.strictEqual(yield* runOneSession(plain, plainSandbox), 0);
			const plainLines = linesOf(yield* plain.stderrFinal);
			assert.strictEqual(plainLines.length, 1);
			assert.match(plainLines[0] ?? "", STARTUP_LINE);

			const { started, sandbox, server } = yield* exporting({
				OTEL_LOGS_EXPORTER: "otlp",
				OTEL_BLRP_SCHEDULE_DELAY: "600000",
			});
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			yield* server.assertOnlyFrames;
			assert.deepStrictEqual(linesOf(yield* server.stderrFinal).map(shape), plainLines.map(shape));
			const logs = yield* started.logs;
			assert.isAbove(logs.length, 0);
			assert.include(JSON.stringify(logs), "okfit-lsp ");
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: the trace level never reaching the server's spans (the variable read in the wrong layer, or beneath the
	// tracer): at `error` no span is sampled, so nothing is sent.
	it.live("OKFIT_TRACE_LEVEL=error exports no spans, where the same run without it exports them", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "ERROR" });
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			assert.deepStrictEqual(otherStderrLines(yield* server.stderrFinal), []);
			assert.deepStrictEqual(yield* started.spans, []);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: a valid spelling being rejected, or `info` dropping the spans an Info run must keep.
	it.live("OKFIT_TRACE_LEVEL=info is accepted and the session's spans still ship", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "info" });
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			assert.deepStrictEqual(otherStderrLines(yield* server.stderrFinal), []);
			// The message spans are `Info` spans: `info` keeps them as it keeps the engine's.
			const names = namesOf(yield* started.spans);
			assert.include(names, SESSION_SPAN);
			assert.include(names, REQUEST_SPAN);
			assert.include(names, NOTIFICATION_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: the level not reaching a span the kit opens at `Debug`: `info` samples the session's own spans and leaves
	// the config read out, where the same run at the default level exports it. The positive control is the sibling test
	// "exports a session's spans", which asserts the read span present; this test alone would pass on a stale span name.
	it.live("OKFIT_TRACE_LEVEL=info leaves out the Debug span of a config read", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "info" });
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			const names = namesOf(yield* started.spans);
			assert.include(names, SESSION_SPAN);
			assert.include(names, "Validate.run");
			assert.notInclude(names, CONFIG_READ_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: an invalid spelling crashing the server, or silencing it: it is ignored with one warning on stderr, and
	// the spans ship at core's `All`.
	it.live("an invalid OKFIT_TRACE_LEVEL warns once on stderr and does not stop the server or its export", () =>
		Effect.gen(function* () {
			const { started, sandbox, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "loud" });
			assert.strictEqual(yield* runOneSession(server, sandbox), 0);
			const stderr = yield* server.stderrFinal;
			assert.strictEqual(stderr.split("OKFIT_TRACE_LEVEL=loud is not a trace level").length - 1, 1);
			assert.include(namesOf(yield* started.spans), SESSION_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);
});
