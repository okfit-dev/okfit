/**
 * @module-tag e2e
 */

// The server lifecycle cases that read this repository's own mounted bundle. Only the okf tier runs them
// (lib/scripts/test-tiers.ts); the rest are in server-lifecycle.e2e.test.ts.

import { execFileSync } from "node:child_process";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { CLI_BIN, REPO_ROOT, SIBLINGS_IMPORT } from "./utils/bins.js";
import { ENV, INITIALIZE, readResponse, spawnMcp } from "./utils/session.js";

const STATELESS_META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "okfit-e2e", version: "0.0.0" },
} as const;

describe("server lifecycle", () => {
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
				params: { name: "describe_vocabulary", arguments: { bundle: "tooling" }, _meta: STATELESS_META },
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
				params: { name: "validate_bundle", arguments: { bundle: "tooling" } },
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
				[...SIBLINGS_IMPORT, CLI_BIN, "validate", "--root", ".", "--bundle", "tooling", "--format", "json"],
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
			assert.strictEqual(envelope.summary.conformance_errors, cliEnvelope.summary.conformance_errors);
			assert.isAbove(envelope.summary.concepts, 0);
		}).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
	);
});
