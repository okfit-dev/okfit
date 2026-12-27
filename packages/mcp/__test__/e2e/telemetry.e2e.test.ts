/**
 * @module-tag e2e
 */

// `okfit-mcp` exports its spans over OTLP when the standard `OTEL_*` variables ask for it, and is unchanged otherwise.
// Each test spawns the built bin against the kit's loopback `OtlpCollector` (`@effected/plugin/testing`) and reads the
// spans it kept, with the resource and times the kit reads from each.
//
// Every delivery assertion sets `OTEL_BSP_SCHEDULE_DELAY` to ten minutes, so the periodic export cannot have fired: a
// span that reached the collector was sent by a flush, either the release of the telemetry layer when stdin closes or
// `beforeExit` on a guard exit.
//
// The child's environment is what `spawnMcp` builds and nothing else: `ChildProcess.make` is never given `extendEnv`,
// so an `OTEL_*` or `OKFIT_TRACE_LEVEL` exported in the shell that runs the suite is not inherited. Only what a test
// passes reaches the bin.

import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import { McpProcess } from "@effected/mcp-kit/testing";
import type { OtlpExportedSpan } from "@effected/plugin/testing";
import { OtlpCollector } from "@effected/plugin/testing";
import { Effect } from "effect";
import { ChildProcess } from "effect/process";
import { MCP_BIN, SIBLINGS_IMPORT } from "./utils/bins.js";
import { TelemetryPlatform } from "./utils/collector.js";

const FIXTURE_PROJECT = resolve(import.meta.dirname, "..", "fixtures", "project");
const BOOT_CRASH = pathToFileURL(resolve(import.meta.dirname, "utils", "bootCrash.mjs")).href;
const LOAD_OBSERVER = pathToFileURL(resolve(import.meta.dirname, "utils", "loadObserver.mjs")).href;
const BUILT_MAIN = pathToFileURL(resolve(dirname(MCP_BIN), "..", "main.js")).href;
/** The exporter's file, which the bundler names with a hash: the one `main.js` imports when an endpoint is set. */
const BUILT_TELEMETRY = new URL(
	/import\("(\.\/telemetry-[^"]+\.js)"\)/.exec(readFileSync(new URL(BUILT_MAIN), "utf8"))?.[1] ??
		"./no-exporter-import.js",
	BUILT_MAIN,
).href;

/** The version the built bin reports as `service.version`: the package's own, which the build stamps into `version.ts`. */
const PACKAGE_VERSION = (
	JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "..", "package.json"), "utf8")) as {
		readonly version: string;
	}
).version;

/** The span core's `McpServer` opens for one tool call: the request span, wrapped around no handler of ours. */
const TOOL_CALL_SPAN = "tools/call validate_bundle";

/**
 * The kit's span for one config file read. It is opened at `Debug`, so it is sampled at core's default level (`All`) and
 * left out once `OKFIT_TRACE_LEVEL` is `info` or above.
 */
const CONFIG_READ_SPAN = "effected.files.AtomicFile.readFileStringOption";
/** The names of the root spans the server's boot exports, sorted: nothing from the engine. */
const BOOT_ROOTS: ReadonlyArray<string> = [
	"Bundle.load",
	"BundleSet.resolve",
	"McpServer/Notifications.notifications/resources/list_changed",
	"McpServer/Notifications.notifications/tools/list_changed",
	"ProjectConfig.resolve",
];

const spawnMcp = (env: Readonly<Record<string, string>>, preload: ReadonlyArray<string> = []) =>
	McpProcess.spawn(
		ChildProcess.make(process.execPath, [...SIBLINGS_IMPORT, ...preload, MCP_BIN], {
			env: {
				PATH: process.env.PATH ?? "",
				HOME: process.env.HOME ?? "",
				NO_COLOR: "1",
				OKFIT_PROJECT_DIR: FIXTURE_PROJECT,
				...env,
			},
		}),
	);

/** A loopback collector for the test's scope. */
const collector = OtlpCollector.make;

/** A temporary directory for the test's scope, removed when the scope closes. */
const scopedTempDir = Effect.acquireRelease(
	Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-mcp-loads-"))),
	(dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

/** The environment that turns the OTLP traces exporter on, with a batch delay that never fires inside a test. */
const exportTo = (url: string): Record<string, string> => ({
	OTEL_EXPORTER_OTLP_ENDPOINT: url,
	OTEL_TRACES_EXPORTER: "otlp",
	OTEL_BSP_SCHEDULE_DELAY: "600000",
});

/** A collector and a server exporting to it, with `extra` added to the server's environment. */
const exporting = (extra: Record<string, string> = {}, preload: ReadonlyArray<string> = []) =>
	Effect.gen(function* () {
		const started = yield* collector;
		const server = yield* spawnMcp({ ...exportTo(started.endpoint), ...extra }, preload);
		return { started, server };
	});

const exitedWithin = (server: McpProcess) =>
	server.exitCode.pipe(
		Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail("did not exit" as const) }),
	);

/** One tool call, read to its response, which must be a result: a server that answers the wrong thing proves nothing. */
const callTool = (server: McpProcess, id: number, name: string, args: Readonly<Record<string, unknown>> = {}) =>
	Effect.gen(function* () {
		yield* server.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
		const { response } = yield* server.readUntilResponse(id);
		assert.isUndefined(response.error);
		assert.isDefined(response.result);
	});

/** Handshake, one tool call, then a clean stdin close. Returns the exit code. */
const runOneToolCall = (server: McpProcess) =>
	Effect.gen(function* () {
		const initialized = yield* server.handshake();
		assert.isUndefined(initialized.error);
		yield* callTool(server, 2, "validate_bundle");
		yield* server.closeStdin;
		return yield* exitedWithin(server);
	});

/**
 * Asserts every line the child wrote to stdout is a JSON-RPC 2.0 message. The transcript holds all of stdout, the lines
 * the test read and the ones it did not, and waits for the child to exit.
 */
const assertJsonRpc = (server: McpProcess) =>
	Effect.gen(function* () {
		const { stdout } = yield* server.transcript;
		for (const line of stdout.split("\n").filter((text) => text !== "")) {
			const message = JSON.parse(line) as { readonly jsonrpc?: unknown };
			assert.strictEqual(message.jsonrpc, "2.0", line);
		}
	});

/** The names of the spans in `spans`, in arrival order. */
const namesOf = (spans: ReadonlyArray<OtlpExportedSpan>): ReadonlyArray<string> => spans.map((span) => span.name);

describe("okfit-mcp telemetry", () => {
	// Catches: a telemetry layer that is never provided under the server (no spans at all), a wrong service name, and
	// a release that does not drain the exporter on a normal shutdown (the 10-minute batch delay means nothing else
	// would send them).
	it.live("exports a tool call's spans", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting();
			assert.strictEqual(yield* runOneToolCall(server), 0);
			const spans = yield* started.spans;
			const names = namesOf(spans);
			// Core's request span and okfit's own engine span, in the one export.
			assert.include(names, TOOL_CALL_SPAN);
			assert.include(names, "Validate.run");
			// The config read is a `Debug` span, sampled at the default level.
			assert.include(names, CONFIG_READ_SPAN);
			assert.isTrue(spans.every((span) => span.resource["service.name"] === "okfit-mcp"));
			assert.isTrue(spans.every((span) => span.resource["service.version"] === PACKAGE_VERSION));
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: the exporter's own log lines reaching stdout, the JSON-RPC wire (a layer built outside the server's
	// launch is not under `LogToStderr` unless the helper provides it). The collector is down and the batch delay is
	// short, so the exporter warns while the server runs.
	it.live("stdout stays JSON-RPC with an unreachable collector", () =>
		Effect.gen(function* () {
			const down = yield* OtlpCollector.refusingEndpoint();
			const server = yield* spawnMcp({ ...exportTo(down), OTEL_BSP_SCHEDULE_DELAY: "100" });
			yield* server.handshake();
			yield* callTool(server, 2, "validate_bundle");
			// The exporter has tried, failed and logged by now. "Disabling exporter" is core's own wording for a failed
			// export, so the wait is for core's text and a reworded line times it out and says so; the invariant below
			// does not depend on it.
			yield* server.stderrUntil((text) => text.includes("Disabling exporter"), { timeout: "10 seconds" });
			yield* server.closeStdin;
			assert.strictEqual(yield* exitedWithin(server), 0);
			// The invariant: every byte of stdout is JSON-RPC, and the exporter's complaint went to stderr.
			yield* assertJsonRpc(server);
			assert.notStrictEqual((yield* server.stderrFinal).trim(), "");
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: spans lost when the client ends the server with `SIGTERM` instead of closing stdin (the other end a server
	// meets): the signal interrupts the program, the telemetry layer is released on the way out, and the exit code for the
	// signal is 0. The call has finished before the signal, so this pins the flush, not an interrupted call. The lifecycle
	// suite only has a comment about the exit code: this test is the one that pins it.
	it.live("a SIGTERM flushes the spans of a finished call and exits 0", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting();
			yield* server.handshake();
			yield* callTool(server, 2, "validate_bundle");
			// The batch delay is ten minutes: nothing has shipped, so what arrives was sent by the flush.
			assert.deepStrictEqual(yield* started.requests, []);
			// `kill` waits for the exit with no time limit, so bound it here.
			yield* server
				.kill("SIGTERM")
				.pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail("did not exit" as const) }));
			assert.strictEqual(yield* exitedWithin(server), 0);
			assert.include(namesOf(yield* started.spans), TOOL_CALL_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: `beforeExit` not handed to `McpGuard.run` (a guard exit skips every finalizer, so the spans that had
	// ended would be lost), and a flush that hangs the guard past its bound. A crash once serving is only logged under
	// the `exitBeforeConnect` policy and runs no hook, so the guard exit this can reach is the boot window: the preload
	// raises one uncaught exception there, after the telemetry layer is built and its first spans have ended.
	it.live("a guard exit flushes", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting({}, ["--import", BOOT_CRASH]);
			assert.strictEqual(yield* exitedWithin(server), 1);
			const stderr = yield* server.stderrFinal;
			assert.include(stderr, "okfit-mcp: uncaughtException");
			assert.include(stderr, "[boot crash]");
			// The hook ran and settled: the guard reports one line when it fails or times out.
			assert.notInclude(stderr, "beforeExit");
			// Nothing else could have shipped them: the batch delay is ten minutes and no finalizer ran.
			const spans = yield* started.spans;
			assert.isAbove(spans.length, 0);
			// What had ended by then includes core's registration notices from the server's boot.
			assert.isTrue(namesOf(spans).some((name) => name.startsWith("McpServer/Notifications.")));
			assert.isTrue(spans.every((span) => span.resource["service.name"] === "okfit-mcp"));
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: a crash the guard only logs being treated as an exit (the hook would flush early and the server stop), or
	// the spans being lost across it. The kit's `injectCrash` at `signal` is the package's own hook for that path: the crash
	// is raised when `SIGUSR2` arrives, so the test sends it after the tool call's span has ended. Under
	// `exitBeforeConnect` it only logs. POSIX only: Windows has no `SIGUSR2`.
	it.live.skipIf(process.platform === "win32")(
		"a crash the guard only logs neither flushes nor stops the server, and the spans still ship at shutdown",
		() =>
			Effect.gen(function* () {
				const { started, server } = yield* exporting({ OKFIT_MCP_TEST_INJECT_CRASH: "signal:uncaughtException" });
				yield* server.handshake();
				yield* callTool(server, 2, "validate_bundle");
				process.kill(server.pid, "SIGUSR2");
				yield* server.stderrUntil((text) => text.includes("[injected]"), { timeout: "10 seconds" });
				// The crash was reported and the server still answered: nothing was flushed.
				assert.deepStrictEqual(yield* started.requests, []);
				yield* callTool(server, 3, "validate_bundle");
				yield* server.closeStdin;
				assert.strictEqual(yield* exitedWithin(server), 0);
				assert.include(namesOf(yield* started.spans), TOOL_CALL_SPAN);
			}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: telemetry that is imported without an endpoint (a gate removed from `main.ts`), or that needs one to
	// boot. A preload records every module the child loads, so "never loaded" is observed, not inferred from silence.
	it.live("imports nothing without an endpoint", () =>
		Effect.gen(function* () {
			const started = yield* collector;
			const logDir = yield* scopedTempDir;
			const loaded = (env: Record<string, string>, name: string) =>
				Effect.gen(function* () {
					const log = join(logDir, `${name}.log`);
					const server = yield* spawnMcp({ ...env, OKFIT_TEST_LOAD_LOG: log }, ["--import", LOAD_OBSERVER]);
					// The server answers: a missing exporter is not a missing server.
					assert.strictEqual(yield* runOneToolCall(server), 0);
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
			const server = yield* spawnMcp({ OTEL_EXPORTER_OTLP_ENDPOINT: started.endpoint });
			assert.strictEqual(yield* runOneToolCall(server), 0);
			assert.strictEqual((yield* server.stderrFinal).trim(), "");
			assert.deepStrictEqual(yield* started.requests, []);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: a server that writes where it did not before when no `OTEL_*` variable is set: stderr is empty.
	it.live("behaves as before with no OTEL_* variable set", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp({});
			assert.strictEqual(yield* runOneToolCall(server), 0);
			assert.strictEqual((yield* server.stderrFinal).trim(), "");
			yield* assertJsonRpc(server);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// An observability typo must not stop the server, and stdout is the JSON-RPC wire: the exporter fails to build (core
	// reads the variables with `Config` and dies), the server serves without telemetry, and stderr gets one line that
	// names the variable and never its value.
	for (const [variable, value] of [
		["OTEL_EXPORTER_OTLP_ENDPOINT", "not a url SECRET"],
		["OTEL_BSP_SCHEDULE_DELAY", "not-a-number-SECRET"],
		["OTEL_SDK_DISABLED", "maybe-SECRET"],
	] as const) {
		it.live(`a malformed ${variable} turns telemetry off and the server serves normally`, () =>
			Effect.gen(function* () {
				const { started, server } = yield* exporting({ [variable]: value });
				// `initialize` and a tool call are both answered.
				assert.strictEqual(yield* runOneToolCall(server), 0);
				assert.strictEqual(yield* server.stderrFinal, `okfit: telemetry is off: ${variable} is not valid\n`);
				yield* assertJsonRpc(server);
				assert.deepStrictEqual(yield* started.requests, []);
			}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
		);
	}

	// What the server exports for one `initialize` and one `validate_bundle`, and how it nests. A span that stays open
	// for the server's life never ends and so never exports: its children would name a parent the collector never saw,
	// and its own root would be missing from the export. So every parent is an exported span, and every root is a
	// request span or ended before the server connected.
	it.live("exports the request's spans nested under it, and no span outlives its request", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting();
			assert.strictEqual(yield* runOneToolCall(server), 0);
			const spans = yield* started.spans;
			const byId = new Map(spans.map((span) => [span.spanId, span]));
			const initialize = spans.find((span) => span.name === "initialize");
			assert.isDefined(initialize);
			if (initialize === undefined) return;

			// Every parent was exported.
			for (const span of spans) {
				if (span.parentSpanId !== undefined) {
					assert.isTrue(byId.has(span.parentSpanId), `${span.name} names a parent that never ended`);
				}
			}
			// Every root is a request span, or ended before `initialize` began (boot work, and core's list-changed notices).
			const isRequest = (span: OtlpExportedSpan) => span.name === "initialize" || span.name.startsWith("tools/call ");
			for (const span of spans.filter((candidate) => candidate.parentSpanId === undefined)) {
				assert.isTrue(
					isRequest(span) || span.endTimeUnixNano <= initialize.startTimeUnixNano,
					`root ${span.name} outlives boot`,
				);
			}

			// The engine's spans hang under the tool call that ran them.
			const ancestors = (span: OtlpExportedSpan): ReadonlyArray<string> => {
				const parent = span.parentSpanId === undefined ? undefined : byId.get(span.parentSpanId);
				return parent === undefined ? [] : [parent.name, ...ancestors(parent)];
			};
			// `validate_bundle` runs on the engine: its `Validate.run` sits under a bundle step, under a dispatch, under the
			// tool call. The boot work (the concept resources load the own bundle) does not run on the engine, so the request's
			// is the only `Validate.run`, and `Validate.runSet` is gone.
			const runs = spans.filter((span) => span.name === "Validate.run");
			assert.strictEqual(runs.length, 1);
			assert.deepStrictEqual(ancestors(runs[0] as OtlpExportedSpan), [
				"Engine.bundleStep",
				"Engine.dispatch",
				TOOL_CALL_SPAN,
			]);
			assert.isFalse(spans.some((span) => span.name === "Validate.runSet"));
			// What is left outside the request is the boot's own work, roots that ended before `initialize`: core's
			// list-changed notices and the own bundle's resolves. No engine span is among them.
			const boot = spans.filter((span) => span.parentSpanId === undefined && !isRequest(span));
			assert.deepStrictEqual([...new Set(boot.map((span) => span.name))].sort(), BOOT_ROOTS);
			// The resolves of the request are under it; the one at boot is a root that ended before `initialize`.
			const resolves = spans.filter(
				(span) => span.name === "ProjectConfig.resolve" || span.name === "BundleSet.resolve",
			);
			assert.isTrue(resolves.some((span) => ancestors(span).includes(TOOL_CALL_SPAN)));
			assert.isTrue(
				resolves.some(
					(span) => span.parentSpanId === undefined && span.endTimeUnixNano <= initialize.startTimeUnixNano,
				),
			);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: core's request span, or okfit's own, recording a tool's arguments or result: document text, config text
	// or an absolute path would leave the machine on okfit's account. The request span carries the method, the protocol
	// version, the request id, the transport and the tool's name. Kit spans (`effected.*`) are not held to this: the git
	// spans carry the repository path, an accepted limit, and the presence assertion below keeps the exclusion visible.
	it.live("records no document text, arguments or paths on the request span or okfit's own spans", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting();
			yield* server.handshake();
			yield* callTool(server, 2, "validate_bundle", {
				documents: [{ path: "metrics/revenue.md", text: "DOCUMENT-TEXT-SENTINEL" }],
			});
			yield* callTool(server, 3, "get_concept", { id: "metrics/revenue" });
			yield* server.closeStdin;
			assert.strictEqual(yield* exitedWithin(server), 0);

			const bodies = JSON.stringify(yield* started.requests);
			assert.notInclude(bodies, "DOCUMENT-TEXT-SENTINEL");
			const spans = yield* started.spans;
			assert.isTrue(spans.some((span) => span.name.startsWith("effected.")));
			const requestKeys = new Set([
				"mcp.method.name",
				"mcp.protocol.version",
				"jsonrpc.request.id",
				"network.transport",
				"gen_ai.operation.name",
				"gen_ai.tool.name",
			]);
			const requestSpans = spans.filter((span) => span.name.startsWith("tools/call "));
			assert.deepStrictEqual(namesOf(requestSpans), [TOOL_CALL_SPAN, "tools/call get_concept"]);
			for (const span of requestSpans) {
				for (const key of Object.keys(span.attributes)) {
					assert.isTrue(requestKeys.has(key), `${span.name} records ${key}`);
				}
			}
			// Every span of okfit's own and core's request spans, whole: the status and the events hold no project path
			// either. This is a session that succeeds: a span that fails exports the error's tag and no message (see the CLI suite).
			const nonKitRaw = JSON.stringify(
				spans.filter((span) => !span.name.startsWith("effected.")).map((span) => span.raw),
			);
			assert.notInclude(nonKitRaw, FIXTURE_PROJECT);
			const looksLikeAPath = /^(?:\/|[A-Za-z]:[\\/])/;
			for (const span of spans.filter((candidate) => !candidate.name.startsWith("effected."))) {
				for (const [key, value] of Object.entries(span.attributes)) {
					assert.isFalse(looksLikeAPath.test(String(value)), `${span.name} records a path in ${key}`);
					assert.notInclude(String(value), FIXTURE_PROJECT, `${span.name} records the project path in ${key}`);
				}
			}
			// The values above can hide a leak under a harmless-looking key, so the shape is held too: a span of okfit's own
			// (neither a kit span, nor core's request span or registration notice) is named `Module.operation`, and records
			// only `okfit.<snake_case>` keys. No semantic-convention key is allowed on them: the allowlist is empty.
			const isOwn = (span: OtlpExportedSpan) =>
				!span.name.startsWith("effected.") &&
				!span.name.startsWith("tools/call ") &&
				!span.name.startsWith("McpServer/") &&
				span.name !== "initialize";
			const own = spans.filter(isOwn);
			assert.isAbove(own.length, 0);
			for (const span of own) {
				assert.match(span.name, /^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/);
				for (const key of Object.keys(span.attributes)) {
					assert.match(key, /^okfit(?:\.[a-z][a-z0-9_]*)+$/, `${span.name} records ${key}`);
				}
			}
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: the trace level never reaching the server's spans (the variable read in the wrong layer, or beneath the
	// tracer): at `error` no span is sampled, so nothing is sent.
	it.live("OKFIT_TRACE_LEVEL=error exports no spans, where the same run without it exports them", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "ERROR" });
			assert.strictEqual(yield* runOneToolCall(server), 0);
			assert.strictEqual((yield* server.stderrFinal).trim(), "");
			assert.deepStrictEqual(yield* started.spans, []);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: a valid spelling being rejected, or `info` dropping the spans an Info run must keep.
	it.live("OKFIT_TRACE_LEVEL=info is accepted and the tool call's span still ships", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "info" });
			assert.strictEqual(yield* runOneToolCall(server), 0);
			assert.strictEqual((yield* server.stderrFinal).trim(), "");
			assert.include(namesOf(yield* started.spans), TOOL_CALL_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: the level not reaching a span the kit opens at `Debug`: `info` samples the tool call's own spans and leaves
	// the config read out, where the same run at the default level exports it. The positive control is the sibling test
	// "exports a tool call's spans", which asserts the read span present; this test alone would pass on a stale span name.
	it.live("OKFIT_TRACE_LEVEL=info leaves out the Debug span of a config read", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "info" });
			assert.strictEqual(yield* runOneToolCall(server), 0);
			const names = namesOf(yield* started.spans);
			assert.include(names, TOOL_CALL_SPAN);
			assert.include(names, "Validate.run");
			assert.notInclude(names, CONFIG_READ_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);

	// Catches: an invalid spelling crashing the server, or silencing it: it is ignored with one warning on stderr, and
	// the spans ship at core's `All`.
	it.live("an invalid OKFIT_TRACE_LEVEL warns once on stderr and does not stop the server or its export", () =>
		Effect.gen(function* () {
			const { started, server } = yield* exporting({ OKFIT_TRACE_LEVEL: "loud" });
			assert.strictEqual(yield* runOneToolCall(server), 0);
			const stderr = yield* server.stderrFinal;
			assert.strictEqual(stderr.split("OKFIT_TRACE_LEVEL=loud is not a trace level").length - 1, 1);
			assert.include(namesOf(yield* started.spans), TOOL_CALL_SPAN);
		}).pipe(Effect.scoped, Effect.provide(TelemetryPlatform)),
	);
});
