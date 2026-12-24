/**
 * The language server's telemetry: OTLP export over the standard `OTEL_*` variables, shared between the server's
 * program and the crash guard's flush. The one file of this package that imports `effect/observability`.
 *
 * @remarks
 * Loaded only by `main.ts`, through a dynamic `import("./telemetry.js")`, and only when `telemetryRequested` says the
 * environment asks for export, so a server with no OTLP endpoint never loads the exporter and the guard's crash
 * handlers are installed before `effect/observability` evaluates. Nothing imports it statically;
 * `__test__/boundaries.test.ts` holds both rules.
 *
 * @packageDocumentation
 */

import { ProcessTelemetry, TelemetryRedaction, TraceLevel } from "@effected/kit";
import { telemetryOffLine } from "@okfit/engine";
import { Cause, Console, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Otlp, OtlpExporter, OtlpSerialization } from "effect/observability";
import { serverLoggers } from "./internal/serverLogger.js";
import { LSP_VERSION } from "./version.js";

/** The exporter as core builds it: it reads the `OTEL_*` variables through `Config` and dies on a value it cannot read. */
const exporter = Otlp.layerFromConfig({
	resource: { serviceName: "okfit-lsp", serviceVersion: LSP_VERSION },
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
 * The kit's `TelemetryRedaction.layer` wraps the exporter and the trace level: a failed span exports the error's tag
 * where it would export the message and the stack trace, and the OTLP logger gets the redacted cause. It rewrites the
 * loggers its own layer adds and no others, so the server's own logger, handed to `ProcessTelemetry.make` as `loggers`
 * below, stays outside the wrap and its stderr line keeps the full cause.
 */
const layer = TelemetryRedaction.layer(Layer.mergeAll(exporterOrOff, TraceLevel.layerFromEnv("OKFIT_TRACE_LEVEL")));

/**
 * The program's `layer` (provided beneath every layer that emits spans) and the `beforeExit` hook (handed to
 * `guard.useBeforeExit`). Bound once, at module level: a second build of `layer` dies.
 *
 * @remarks
 * `ProcessTelemetry` builds `layer` on a runtime of its own, whose logger set starts as Effect's default (the default
 * logger and the tracer logger), and the OTLP logger merges with the set it finds: without `loggers`, exporting logs
 * would swap the server's logger for that default set. With `serverLoggers` installed beneath the layer, the set is
 * the server's logger and the OTLP one.
 *
 * @internal
 */
export const telemetry = ProcessTelemetry.make({
	layer,
	flush: OtlpExporter.Flusher.use((flusher) => flusher.flush),
	loggers: serverLoggers,
});
