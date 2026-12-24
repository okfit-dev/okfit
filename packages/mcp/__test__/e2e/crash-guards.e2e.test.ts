/**
 * @module-tag e2e
 */

import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { McpProcess } from "@effected/mcp-kit/testing";
import { Effect } from "effect";
import { ChildProcess } from "effect/process";
import { MCP_BIN, REPO_ROOT, SIBLINGS_IMPORT } from "./utils/bins.js";

const spawnWithCrash = (injection: string) =>
	McpProcess.spawn(
		ChildProcess.make(process.execPath, [...SIBLINGS_IMPORT, MCP_BIN], {
			env: {
				PATH: process.env.PATH ?? "",
				HOME: process.env.HOME ?? "",
				NO_COLOR: "1",
				OKFIT_PROJECT_DIR: REPO_ROOT,
				OKFIT_MCP_TEST_INJECT_CRASH: injection,
			},
		}),
	);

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

// The `exitBeforeConnect` policy in `src/main.ts`, both halves, against the
// built bin: a stray crash before the server is serving exits 1; the same
// crash once serving is logged and the server keeps answering.
describe("crash guards", () => {
	for (const kind of ["uncaughtException", "unhandledRejection"] as const) {
		it.live(`a ${kind} before the server is serving exits 1 with a report on stderr`, () =>
			Effect.gen(function* () {
				const server = yield* spawnWithCrash(`load:${kind}`);
				const code = yield* server.exitCode.pipe(
					Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail("did not exit" as const) }),
				);
				assert.strictEqual(code, 1);
				const stderr = yield* server.stderrSoFar;
				assert.include(stderr, "okfit-mcp");
				assert.include(stderr, "[injected]");
			}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
		);

		// `signal` lets the test choose the moment: the crash is raised when `SIGUSR2` arrives, here after the handshake
		// and a request have been answered, so the server is serving. POSIX only: Windows has no `SIGUSR2`.
		it.live.skipIf(process.platform === "win32")(
			`a ${kind} once serving is logged and the server keeps answering`,
			() =>
				Effect.gen(function* () {
					const server = yield* spawnWithCrash(`signal:${kind}`);
					yield* server.send(INITIALIZE);
					yield* server.readUntilResponse(1);
					yield* server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
					process.kill(server.pid, "SIGUSR2");
					// The report is raised synchronously in the signal listener, but it is written to a pipe: wait on stderr
					// (real clock) rather than read it once.
					const stderr = yield* server.stderrUntil((text) => text.includes("[injected]"), { timeout: "5 seconds" });
					assert.include(stderr, "[injected]");
					// The crash was only logged: the server still answers.
					yield* server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
					const { response } = yield* server.readUntilResponse(2);
					const tools = (response as { readonly result: { readonly tools: ReadonlyArray<unknown> } }).result.tools;
					assert.strictEqual(tools.length, 10);
					yield* server.closeStdin;
					const code = yield* server.exitCode.pipe(
						Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.fail("did not exit" as const) }),
					);
					assert.strictEqual(code, 0);
				}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
		);
	}
});
