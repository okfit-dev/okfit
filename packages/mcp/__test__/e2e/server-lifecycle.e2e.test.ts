/**
 * @module-tag e2e
 */

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { McpProcess } from "@effected/mcp-kit/testing";
import { Effect } from "effect";
import { ChildProcess } from "effect/process";
import { CLI_BIN, MCP_BIN, REPO_ROOT, SIBLINGS_IMPORT } from "./utils/bins.js";
import { readUntilErrorCode } from "./utils/wire.js";

const MISSING_BUNDLE_FIXTURE = resolve(import.meta.dirname, "..", "fixtures", "missing-bundle");

/**
 * Spawns the built bin as a long-lived server over `@effected/mcp-kit/testing`'s
 * `McpProcess`, which provides `send`/`nextLine`/`closeStdin`/`exitCode`/
 * `stderrSoFar` plus `readUntilResponse` (used below to skip past
 * interleaved notifications).
 */
const spawnMcp = (env: Readonly<Record<string, string>>) =>
	McpProcess.spawn(ChildProcess.make(process.execPath, [...SIBLINGS_IMPORT, MCP_BIN], { env }));

const ENV = {
	PATH: process.env.PATH ?? "",
	HOME: process.env.HOME ?? "",
	NO_COLOR: "1",
	OKFIT_PROJECT_DIR: REPO_ROOT,
} as const;

const INITIALIZE = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "okfit-e2e", version: "0.0.0" },
	},
} as const;

const STATELESS_META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "okfit-e2e", version: "0.0.0" },
} as const;

/**
 * This server sends `notifications/tools/list_changed` and (once, sometimes
 * twice -- once per registered resource layer) `notifications/resources/list_changed`
 * after boot, and their arrival on stdout interleaves with the next
 * request/response pair rather than always preceding it -- reproduced
 * directly against the built bin, where a `validate_bundle` call (slow
 * enough to leave room for the notification) received three notification
 * lines before its own response. `@effected/mcp-kit/testing`'s `McpProcess.readUntilResponse`
 * is exactly this: it reads past interleaved notifications to the matching
 * id and returns `{ response, seen }`, `seen` carrying every line read along
 * the way (notifications included) for the one case below that wants to
 * inspect all of them.
 */
const readResponse = (server: McpProcess, id: number) =>
	Effect.map(server.readUntilResponse(id), ({ response }) => response);

describe("server lifecycle", () => {
	it.effect("completes the initialize handshake and lists eight tools over real stdio", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp(ENV);
			yield* server.send(INITIALIZE);
			const initialized = (yield* readResponse(server, 1)) as {
				readonly result: { readonly protocolVersion: string; readonly serverInfo: { readonly name: string } };
			};
			assert.strictEqual(initialized.result.serverInfo.name, "okfit");
			assert.strictEqual(initialized.result.protocolVersion, "2025-11-25");
			yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
			yield* server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
			const listed = (yield* readResponse(server, 2)) as {
				readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
			};
			assert.strictEqual(listed.result.tools.length, 8);
			yield* server.closeStdin;
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.effect("every stdout line parses as a JSON-RPC message, including a failing tool call", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp(ENV);
			yield* server.send(INITIALIZE);
			const { seen: fromInitialize } = yield* server.readUntilResponse(1);
			yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
			yield* server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
			const { seen: fromToolsList } = yield* server.readUntilResponse(2);
			// A failing tool call is the one wire-reachable path that used to
			// emit a log line (final whole-branch review, Important finding 2).
			// Since effect@4.0.0-rc.116 a DECLARED failure is rendered without
			// logging, so this no longer exercises the logger -- the stderr case
			// below does that at boot instead -- but it still proves a failing
			// call's frame parses like every other line.
			yield* server.send({
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "get_concept", arguments: { id: "nope" } },
			});
			const { seen: fromFailingCall } = yield* server.readUntilResponse(3);
			for (const line of [...fromInitialize, ...fromToolsList, ...fromFailingCall]) {
				assert.strictEqual(line.jsonrpc, "2.0");
			}
			yield* server.closeStdin;
			// Everything the server wrote to stdout, the lines read above and any it wrote after them, is JSON-RPC, and the
			// run's stderr holds no protocol bytes.
			const { stdout, stderr } = yield* server.transcript;
			const lines = stdout.split("\n").filter((text) => text !== "");
			assert.isAtLeast(lines.length, 3);
			for (const line of lines) {
				assert.strictEqual((JSON.parse(line) as { readonly jsonrpc?: unknown }).jsonrpc, "2.0", line);
			}
			assert.notInclude(stderr, '"jsonrpc"');
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	// Pins the log destination, not only the absence of protocol bytes:
	// with `Logger.LogToStderr` provided, a log line lands here instead of on
	// stdout (Critical finding 1). Since effect@4.0.0-rc.116 the runtime no
	// longer logs a DECLARED tool failure (only the internal branch goes
	// through `Effect.logError` + `ErrorReporter`), so the old probe -- a
	// `get_concept` miss -- emits nothing. The one internal log site the wire
	// can still reach is `ConceptResources`' boot-time
	// `could not load the bundle` line, provoked here by pointing the server
	// at a project whose config names a bundle directory that does not exist.
	it.effect("stderr carries no protocol bytes and receives the boot-time bundle-load log line", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp({ ...ENV, OKFIT_PROJECT_DIR: MISSING_BUNDLE_FIXTURE });
			yield* server.send(INITIALIZE);
			yield* readResponse(server, 1);
			yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
			yield* server.send({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "get_concept", arguments: { id: "nope" } },
			});
			const failing = (yield* readResponse(server, 2)) as { readonly result: { readonly isError?: boolean } };
			assert.strictEqual(failing.result.isError, true);
			const stderr = yield* server.stderrSoFar;
			assert.notOk(stderr.includes('"jsonrpc"'));
			assert.notOk(stderr.includes('"method"'));
			assert.ok(stderr.includes("could not load the bundle"));
			yield* server.closeStdin;
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.effect("answers server/discover on 2026-07-28 with no handshake, then serves a tool call", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp(ENV);
			yield* server.send({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: STATELESS_META } });
			const discovered = (yield* readResponse(server, 1)) as {
				readonly result: { readonly supportedVersions: ReadonlyArray<string>; readonly instructions?: string };
			};
			assert.deepStrictEqual(discovered.result.supportedVersions, ["2026-07-28", "2025-11-25", "2025-06-18"]);
			assert.ok((discovered.result.instructions ?? "").length > 0);
			yield* server.send({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "describe_vocabulary", arguments: {}, _meta: STATELESS_META },
			});
			const called = (yield* readResponse(server, 2)) as {
				readonly result: {
					readonly resultType?: string;
					readonly structuredContent?: unknown;
					readonly isError?: boolean;
				};
			};
			assert.strictEqual(called.result.resultType, "complete");
			assert.notOk(called.result.isError);
			assert.ok(called.result.structuredContent);
			const stderr = yield* server.stderrSoFar;
			assert.strictEqual(stderr, "");
			yield* server.closeStdin;
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	// Cross-checks §5.7's envelope construction against the CLI's own
	// (`okfit validate --format json`) run over the same repo root, so a
	// drift between the two is caught. The warning count is NOT hard-coded
	// (contract gate 9; Task E1 changes it from ten to eleven): the two runs
	// are compared to each other rather than to a literal.
	it.effect("validate_bundle over the wire matches okfit validate's own exit_code and diagnostic counts", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp(ENV);
			yield* server.send(INITIALIZE);
			yield* readResponse(server, 1);
			yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
			yield* server.send({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "validate_bundle", arguments: {} },
			});
			const response = (yield* readResponse(server, 2)) as {
				readonly result: {
					readonly structuredContent: {
						readonly exit_code: number;
						readonly summary: {
							readonly lint_warnings: number;
							readonly concepts: number;
							readonly conformance_errors: number;
						};
					};
				};
			};
			const envelope = response.result.structuredContent;
			yield* server.closeStdin;

			const cliOutput = execFileSync(
				process.execPath,
				[...SIBLINGS_IMPORT, CLI_BIN, "validate", "--root", ".", "--format", "json"],
				{
					cwd: REPO_ROOT,
					env: { PATH: ENV.PATH, HOME: ENV.HOME, NO_COLOR: "1" },
					encoding: "utf8",
				},
			);
			const cliEnvelope = JSON.parse(cliOutput) as {
				readonly exit_code: number;
				readonly summary: {
					readonly lint_warnings: number;
					readonly concepts: number;
					readonly conformance_errors: number;
				};
			};

			assert.strictEqual(envelope.exit_code, cliEnvelope.exit_code);
			assert.strictEqual(envelope.summary.lint_warnings, cliEnvelope.summary.lint_warnings);
			assert.strictEqual(envelope.summary.concepts, cliEnvelope.summary.concepts);
			assert.strictEqual(envelope.exit_code, 0);
			assert.strictEqual(envelope.summary.conformance_errors, 0);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	// Settles contract §11 item 2 and N-8: stdin EOF ends `layerStdio`'s
	// scope and the process exits well within two seconds -- confirmed both
	// here and by a standalone spawn outside Vitest. N-8's escape hatch (an
	// explicit stdin `end` handler in `bin.ts`) is prescribed only if the
	// process does NOT exit within the window; it does, so that hatch is not
	// needed. Since effect 4.1.3 core marks the stdin-EOF interrupt with
	// `Runtime.InterruptExitCode` 0, so even `runMain`'s `defaultTeardown`
	// exits 0 here; `McpStdio.teardown` (main.ts) still maps the
	// unannotated SIGINT/SIGTERM interrupts to 0, since this is the ordinary
	// end of every session rather than a kill.
	// I4 (final whole-branch review): `McpStdio.layer`'s stdin guard is
	// "load-bearing, not a style choice" (server.ts's own doc comment), but
	// nothing under `__test__` exercised it before this test. A malformed
	// line gets `-32700`, a syntactically-JSON-but-not-JSON-RPC value (a bare
	// `null`) gets `-32600`, both with `id: null`, and the server keeps
	// serving afterward -- proven here by completing a real `initialize`
	// right after. `McpProcess.sendRaw` writes the two malformed lines
	// exactly as given (no JSON encoding), and `readUntilErrorCode`
	// (`./utils/wire.ts`) reads past any interleaved notification to the
	// matching error frame, the same "skip what you don't want" posture
	// `readUntilResponse` uses for a response id.
	it.effect("recovers from a malformed stdin line and a non-JSON-RPC value, and keeps serving", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp(ENV);

			yield* server.sendRaw("not json\n");
			const parseError = yield* readUntilErrorCode(server, -32700);
			assert.strictEqual(parseError.id, null);

			yield* server.sendRaw("null\n");
			const invalidRequest = yield* readUntilErrorCode(server, -32600);
			assert.strictEqual(invalidRequest.id, null);

			yield* server.send(INITIALIZE);
			const initialized = (yield* readResponse(server, 1)) as {
				readonly result: { readonly protocolVersion: string; readonly serverInfo: { readonly name: string } };
			};
			assert.strictEqual(initialized.result.serverInfo.name, "okfit");
			assert.strictEqual(initialized.result.protocolVersion, "2025-11-25");

			yield* server.closeStdin;
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	it.effect("exits 0 within two seconds of stdin closing", () =>
		Effect.gen(function* () {
			const server = yield* spawnMcp(ENV);
			yield* server.send(INITIALIZE);
			yield* readResponse(server, 1);
			yield* server.closeStdin;
			const code = yield* server.exitCode.pipe(
				Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.fail("did not exit" as const) }),
			);
			assert.strictEqual(code, 0);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);
});
