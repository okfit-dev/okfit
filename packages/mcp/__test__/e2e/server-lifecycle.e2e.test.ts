/**
 * @module-tag e2e
 */

// The cases that read the repository's own mounted bundle are in server-lifecycleBundle.e2e.test.ts.

import { resolve } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { ENV, INITIALIZE, exitedWithin, readResponse, spawnMcp } from "./utils/session.js";
import { readUntilErrorCode } from "./utils/wire.js";

const MISSING_BUNDLE_FIXTURE = resolve(import.meta.dirname, "..", "fixtures", "missing-bundle");

describe("server lifecycle", () => {
	it.effect("completes the initialize handshake and lists twelve tools over real stdio", () =>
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
			assert.strictEqual(listed.result.tools.length, 12);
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
			assert.strictEqual(yield* exitedWithin(server, "2 seconds"), 0);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);

	// The check above can fail: a stopped server ends on nothing but SIGKILL.
	it.effect.skipIf(process.platform === "win32")(
		"a server that hangs fails that check within its limit and is gone afterwards",
		() =>
			Effect.gen(function* () {
				const started = performance.now();
				const [failure, pid] = yield* Effect.gen(function* () {
					const server = yield* spawnMcp(ENV);
					yield* server.send(INITIALIZE);
					yield* readResponse(server, 1);
					process.kill(server.pid, "SIGSTOP");
					yield* server.closeStdin;
					return [yield* Effect.flip(exitedWithin(server, "2 seconds")), server.pid] as const;
				}).pipe(Effect.scoped);
				assert.strictEqual(failure, "did not exit");
				// The start of the server, the limit and the second between SIGTERM and SIGKILL, with room for a busy machine.
				assert.isBelow(performance.now() - started, 15_000);
				assert.throws(() => process.kill(pid, 0), /ESRCH/);
			}).pipe(Effect.provide(NodeServices.layer)),
		20_000,
	);
});
