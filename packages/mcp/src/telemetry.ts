/**
 * The MCP server's telemetry: OTLP export over the standard `OTEL_*` variables, shared between the server's layer and
 * the crash guard's flush. The one file of this package that imports `effect/observability`.
 *
 * @remarks
 * Loaded only by `main.ts`, through a dynamic `import("./telemetry.js")`, and only when `telemetryRequested` says the
 * environment asks for export, so a server with no OTLP endpoint never loads the exporter and the guard's crash
 * handlers are installed before `effect/observability` evaluates. Nothing imports it statically;
 * `__test__/boundaries.test.ts` holds both rules.
 *
 * @packageDocumentation
 */

import { TelemetryRedaction, TraceLevel } from "@effected/kit";
import { McpTelemetry } from "@effected/mcp-kit";
import { telemetryOffLine } from "@okfit/engine";
import { Cause, Console, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Otlp, OtlpExporter, OtlpSerialization } from "effect/observability";
import { MCP_VERSION } from "./version.js";

/** The exporter as core builds it: it reads the `OTEL_*` variables through `Config` and dies on a value it cannot read. */
const exporter = Otlp.layerFromConfig({
	resource: { serviceName: "okfit-mcp", serviceVersion: MCP_VERSION },
}).pipe(Layer.provide(Layer.mergeAll(OtlpSerialization.layerJson, FetchHttpClient.layer)));

/**
 * The exporter, or no telemetry when it cannot be built. A variable core cannot read (an endpoint that is not a URL, a
 * delay that is not a number) would otherwise stop the server: core builds the exporter with `Effect.orDie`.
 *
 * @remarks
 * The fallback writes one line to stderr, never stdout (the JSON-RPC wire), naming the variable and never its value.
 * It provides the same `OtlpExporter.Flusher` the no-endpoint path of core installs, because `flush` and `beforeExit`
 * read it: an empty flusher flushes nothing. An interrupt falls back to that flusher silently. The fallback replaces
 * the whole of `Otlp.layerFromConfig`, so it drops all three signals' exporters: a logs or metrics exporter that had
 * already built goes with the traces one.
 */
const exporterOrOff = exporter.pipe(
	Layer.catchCause((cause) =>
		Cause.hasInterruptsOnly(cause)
			? OtlpExporter.layerFlusher
			: Layer.merge(Layer.effectDiscard(Console.error(telemetryOffLine(cause))), OtlpExporter.layerFlusher),
	),
);

/**
 * One build of the exporter. With no endpoint core installs a flusher and no exporter, so a server launched without
 * the variables makes no network call. The trace level comes from `OKFIT_TRACE_LEVEL`, the variable the other entry
 * points read.
 *
 * @remarks
 * The kit's `TelemetryRedaction.layer` wraps it, so a failed span exports the error's tag where it would export the
 * message and the stack trace, and the OTLP logger gets the redacted cause. The server's own stderr is unchanged.
 */
const layer = TelemetryRedaction.layer(Layer.mergeAll(exporterOrOff, TraceLevel.layerFromEnv("OKFIT_TRACE_LEVEL")));

/**
 * The server's `layer` (provided beneath `ServerLayer`) and the `beforeExit` hook (handed to `McpGuard.run`). Bound
 * once, at module level: a second build of `layer` dies.
 *
 * @internal
 */
export const telemetry = McpTelemetry.make({
	layer,
	flush: OtlpExporter.Flusher.use((flusher) => flusher.flush),
});
