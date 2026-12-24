/**
 * The assembled okfit MCP server program.
 *
 * @packageDocumentation
 */

import { McpGuard } from "@effected/mcp-kit/guard";
import type { Distribution } from "@okfit/engine";

/**
 * Options `@okfit/plugin`'s `okfit-mcp` bin shim (and only it, today) passes
 * to {@link main}. `distribution` names the meta-package the server was
 * launched through; omitted for a direct install of `@okfit/mcp` (okfit
 * #137).
 *
 * @public
 */
export interface MainOptions {
	readonly distribution?: Distribution;
}

/**
 * Run the okfit MCP server over stdio. Owns the process.
 *
 * `McpGuard.run` (`@effected/mcp-kit/guard`, itself free of static runtime
 * imports) installs the crash guards before `load` evaluates the server
 * graph, so a throw during module evaluation is still reported on stderr.
 * This module therefore carries no other static runtime import (`Distribution`
 * is type-only). The guard launches the server with `McpStdio.launch` and
 * `McpStdio.teardown` (stdin EOF exits `0`, not `130`).
 *
 * Policy is `exitBeforeConnect` for both events. Every tool reloads the
 * bundle per call and the one write tool writes each file atomically, so a stray
 * error while serving has no state to corrupt, and dying mid-session would only deregister the tools from the
 * client: the guard logs and keeps serving. Before serving the same error means
 * a broken boot, so it exits `1`. A `load()` that rejects is `startup failed`,
 * exit `1`, whatever the policy.
 *
 * @public
 */
export const main = (options: MainOptions = {}): Promise<void> =>
	McpGuard.run({
		label: "okfit-mcp",
		host: process,
		policy: { onUncaught: "exitBeforeConnect", onRejection: "exitBeforeConnect" },
		// Test-only: the e2e suite sets it to raise one stray crash before
		// `load()` or once serving. Never set in a normal install.
		injectCrash: McpGuard.parseInjectCrash(process.env.OKFIT_MCP_TEST_INJECT_CRASH),
		load: async () => {
			// No static imports of the server graph above this line.
			const NodeRuntime = await import("@effect/platform-node/NodeRuntime");
			const {
				GrantOverride,
				OkfitPlatform,
				PluginHooks,
				ProcessOwner,
				betterleaksLayer,
				ignoredRootsNote,
				parseTrustedRoots,
				pluginHooksOf,
				processOwnerOf,
				profileGrantsLayer,
				telemetryRequested,
			} = await import("@okfit/engine");
			const { delimiter, isAbsolute } = await import("node:path");
			const { Layer } = await import("effect");
			const { resolveMcpProjectRoot } = await import("./internal/projectRoot.js");
			const { ServerLayer } = await import("./server.js");

			const projectRoot = resolveMcpProjectRoot(process.env, process.cwd());
			// Who the user is, for the check that profile code comes from files they own (the engine reads no `process`). A
			// platform with no user id asks, explicitly, for the owner of the working directory instead.
			const owner = Layer.succeed(ProcessOwner, processOwnerOf(process.getuid?.()));
			// The user's profile-code grants, read from the data directory at each call, so a grant written while the server runs counts
			// on the next one; and `OKFIT_TRUSTED_ROOTS`, the one override, for a run no person is at. The server cannot ask the user, so
			// without a grant a repository's profile code stays held (`profile-code-skipped` names the command to run in a terminal).
			const { override, ignored } = parseTrustedRoots(process.env.OKFIT_TRUSTED_ROOTS, { delimiter, isAbsolute });
			if (ignored > 0) {
				// stdout is the protocol: a note goes to stderr.
				process.stderr.write(`${ignoredRootsNote(override.source, ignored)}\n`);
			}
			const grants = Layer.merge(
				profileGrantsLayer.pipe(Layer.provide(OkfitPlatform)),
				Layer.succeed(GrantOverride, override),
			);
			const layer = ServerLayer(projectRoot, options).pipe(
				Layer.provide(OkfitPlatform),
				Layer.provideMerge(owner),
				Layer.provideMerge(grants),
				// The switch as this server's environment has it, which is the host's that started it.
				Layer.provideMerge(Layer.succeed(PluginHooks, pluginHooksOf(process.env.OKFIT_HOOKS))),
				Layer.provideMerge(betterleaksLayer),
			);
			// Export spans over OTLP only when the standard `OTEL_*` variables ask for it. The exporter module
			// is loaded by a dynamic import, so a server that asks for nothing never loads it (`boundaries.test.ts`
			// holds that `./telemetry.js` is imported nowhere else, and an e2e that the built server loads it only
			// with an endpoint).
			if (!telemetryRequested(process.env)) {
				return { layer, runMain: NodeRuntime.runMain };
			}
			const { telemetry } = await import("./telemetry.js");
			// Telemetry goes beneath the server, so every handler fiber sees the tracer; `beforeExit` flushes the
			// same exporter when the guard exits.
			return {
				layer: layer.pipe(Layer.provide(telemetry.layer)),
				runMain: NodeRuntime.runMain,
				beforeExit: telemetry.beforeExit,
			};
		},
	});
