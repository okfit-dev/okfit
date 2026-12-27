/**
 * The assembled okfit LSP server program.
 *
 * @packageDocumentation
 */

import { ProcessGuard } from "@effected/kit/guard";

/**
 * Options `@okfit/plugin`'s `okfit-lsp` bin shim (and only it, today) passes
 * to {@link main}. `distribution` names the meta-package the server was
 * launched through; omitted for a direct install of `@okfit/lsp`.
 *
 * @public
 */
export interface MainOptions {
	readonly distribution?: { readonly name: string; readonly version: string };
}

/**
 * Run the okfit LSP server over stdio. Owns the process.
 *
 * `ProcessGuard.run` (`@effected/kit/guard`, itself free of static runtime
 * imports) installs the crash guards before `load` evaluates the server
 * graph, so a throw during module evaluation is still reported on stderr
 * rather than crashing silently. This module therefore carries no other
 * static runtime import (`MainOptions` spells out the one type it needs); adding one would
 * defeat that.
 *
 * Policy is `exitBeforeConnect` for both events, the same as
 * `packages/mcp/src/main.ts`. Before the transport is up a stray error means
 * a broken boot, so the guard exits `1`. Once serving, every answer is derived
 * from the bundle on disk and the client's open documents, and Claude Code
 * does not reliably respawn a language server that exits, so dying on a stray
 * error would silently take every diagnostic away; the guard logs it to stderr
 * and keeps serving. A `load()` that rejects is `startup failed`, exit `1`,
 * whatever the policy.
 *
 * Telemetry is opt-in: when the standard `OTEL_*` variables ask for OTLP export (`telemetryRequested`), `main`
 * loads `./telemetry.js` with a dynamic import, provides its layer beneath the program's span-emitting layers
 * and registers its `beforeExit` flush with the guard. With no endpoint nothing is loaded and nothing is
 * written. A value the exporter cannot read turns telemetry off with one line on stderr; it never stops the
 * server and never reaches stdout, the JSON-RPC wire.
 *
 * `makeReferenceTransport` is built with `streams` set to `process.stdin`
 * and `process.stdout` explicitly: without `streams` the library falls
 * back to its own node-entry argv handling and calls `process.exit` itself
 * from a `finally`, before `listen` ever resolves (`protocol/reference.ts`).
 * With `streams`, the transport owns the lifecycle and `listen` resolves
 * with a `ListenOutcome` this module maps to an exit code itself. `--stdio`
 * on the command line is therefore accepted and ignored; `--node-ipc`,
 * `--socket` and `--pipe`, which only make sense for the library's own argv
 * handling, are not supported.
 *
 * @public
 */
export const main = (options: MainOptions = {}): Promise<void> =>
	ProcessGuard.run({
		label: "okfit-lsp",
		host: process,
		policy: { onUncaught: "exitBeforeConnect", onRejection: "exitBeforeConnect" },
		// Test-only: the e2e suite sets it to raise one stray crash before
		// `load()` or once serving. Never set in a normal install.
		injectCrash: ProcessGuard.parseInjectCrash(process.env.OKFIT_LSP_TEST_INJECT_CRASH),
		load: async (guard) => {
			// No static imports of the server graph above this line.
			const [
				NodeRuntime,
				{ LspStdio },
				{ configServicesLayer, betterleaksLayer, profileCodeTrust, telemetryRequested },
				{ GitHistory },
				{ BUILTIN_PROFILES },
				{ Effect, Layer },
				{ serverLogger },
				{ makeReferenceTransport },
				{ serve },
				{ delimiter, isAbsolute },
			] = await Promise.all([
				import("@effect/platform-node/NodeRuntime"),
				import("@effected/lsp"),
				import("@okfit/engine"),
				import("@okfit/profiles"),
				import("@okfit/profiles/builtin"),
				import("effect"),
				import("./internal/serverLogger.js"),
				import("./protocol/reference.js"),
				import("./server.js"),
				import("node:path"),
			]);

			// Export spans over OTLP only when the standard `OTEL_*` variables ask for it. The exporter module is
			// loaded by a dynamic import, so a server that asks for nothing never loads it (`boundaries.test.ts`
			// holds that `./telemetry.js` is imported nowhere else, and an e2e that the built server loads it
			// only with an endpoint).
			const telemetry = telemetryRequested(process.env) ? (await import("./telemetry.js")).telemetry : undefined;
			// Before the server starts: a guard exit skips every finalizer, so this is the only thing that
			// flushes the exporter on one.
			if (telemetry !== undefined) guard.useBeforeExit(telemetry.beforeExit);

			// The user's profile-code grants, read from the data directory at each resolution, and `OKFIT_TRUSTED_ROOTS`, the one
			// override; and who the user is, for the check that profile code comes from files they own (a platform with no user id
			// asks for the owner of the working directory instead). A note about ignored entries goes to stderr: stdout is the JSON-RPC wire.
			const trust = profileCodeTrust({
				trustedRoots: process.env.OKFIT_TRUSTED_ROOTS,
				uid: process.getuid?.(),
				delimiter,
				isAbsolute,
			});
			if (trust.note !== undefined) process.stderr.write(`${trust.note}\n`);

			const program = Effect.gen(function* () {
				const transport = yield* makeReferenceTransport({ streams: { input: process.stdin, output: process.stdout } });
				// The transport owns stdin/stdout from here: a stray error now is a
				// serving error, not a broken boot.
				guard.markConnected();
				// A `ListenOutcome` is already an `LspSessionEnd`: `LspStdio` maps it to
				// the exit code (`1` only for `exit` without `shutdown`).
				return yield* serve(transport, options);
			}).pipe(
				Effect.scoped,
				// One provide: the logger sits under the platform and git layers too,
				// so their construction logs through it. `consolePretty` honours
				// `LogToStderr`, which `LspStdio.launch` provides around the whole
				// program, so no log line reaches stdout, the JSON-RPC wire. Telemetry
				// is built right after the logger and before every layer that emits
				// spans. Its exporter is built on a runtime of its own, so the logger
				// installed here does not reach it: `telemetry.ts` hands the same loggers
				// to `ProcessTelemetry.make` as `loggers`, and the OTLP logger merges with
				// those. This provide is the logger of a server that exports nothing.
				Effect.provide(
					GitHistory.layer.pipe(
						// Built once for the process, so every window shares the one profile resolver.
						Layer.provideMerge(configServicesLayer({ builtins: BUILTIN_PROFILES, trust })),
						Layer.provideMerge(betterleaksLayer),
						Layer.provideMerge(telemetry?.layer ?? Layer.empty),
						Layer.provideMerge(serverLogger),
					),
				),
			);

			// `launch` reports a launch failure on stderr (`runMain` would write it
			// to stdout) and `teardown` always ends the process with the exit code:
			// a code-0 exit would otherwise wait on stdin, which the client never
			// closes first.
			NodeRuntime.runMain(LspStdio.launch(program), { teardown: LspStdio.teardown(process) });
		},
	});
