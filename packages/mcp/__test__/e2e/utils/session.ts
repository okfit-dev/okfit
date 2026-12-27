import { McpProcess } from "@effected/mcp-kit/testing";
import type { Duration } from "effect";
import { Clock, Effect } from "effect";
import { ChildProcess } from "effect/process";
import { MCP_BIN, REPO_ROOT, SIBLINGS_IMPORT } from "./bins.js";

/**
 * Spawns the built bin as a long-lived server over `@effected/mcp-kit/testing`'s
 * `McpProcess`, which provides `send`/`nextLine`/`closeStdin`/`exitCode`/
 * `stderrSoFar` plus `readUntilResponse` (used to skip past
 * interleaved notifications). When the scope closes, a server that has not
 * ended a second after `SIGTERM` gets `SIGKILL`, so a hung one is not left.
 */
export const spawnMcp = (env: Readonly<Record<string, string>>) =>
	McpProcess.spawn(
		ChildProcess.make(process.execPath, [...SIBLINGS_IMPORT, MCP_BIN], { env, forceKillAfter: "1 second" }),
	);

export const ENV = {
	PATH: process.env.PATH ?? "",
	HOME: process.env.HOME ?? "",
	NO_COLOR: "1",
	OKFIT_PROJECT_DIR: REPO_ROOT,
} as const;

export const INITIALIZE = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "okfit-e2e", version: "0.0.0" },
	},
} as const;

/**
 * The server's exit code, or a failure when it has not exited within `limit`. The limit counts real time, under
 * `it.effect` too: a child does not wait for the test clock, which stands still.
 */
export const exitedWithin = (server: McpProcess, limit: Duration.Input) =>
	server.exitCode.pipe(
		Effect.timeoutOrElse({ duration: limit, orElse: () => Effect.fail("did not exit" as const) }),
		Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
	);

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
 * the way (notifications included) for a case that wants to
 * inspect all of them.
 */
export const readResponse = (server: McpProcess, id: number) =>
	Effect.map(server.readUntilResponse(id), ({ response }) => response);
