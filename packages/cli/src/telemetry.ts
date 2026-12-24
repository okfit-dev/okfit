/**
 * The CLI's OpenTelemetry exporter: the one file of this package that imports `effect/observability`.
 *
 * @remarks
 * `main.ts` loads this module with a dynamic `import("./telemetry.js")` only when `telemetryRequested` says the
 * environment asks for export, so a run with no OTLP endpoint never loads the exporter. Nothing imports it
 * statically; `__test__/boundaries.test.ts` holds both rules.
 *
 * @packageDocumentation
 */

import { TelemetryRedaction } from "@effected/kit";
import { telemetryOffLine } from "@okfit/engine";
import { Cause, Console, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Otlp, OtlpSerialization } from "effect/observability";
import { CLI_VERSION } from "./version.js";

/** The exporter as core builds it: it reads the `OTEL_*` variables through `Config` and dies on a value it cannot read. */
const exporter = Otlp.layerFromConfig({
	resource: { serviceName: "okfit", serviceVersion: CLI_VERSION },
}).pipe(Layer.provide(Layer.mergeAll(OtlpSerialization.layerJson, FetchHttpClient.layer)));

/**
 * The exporter, configured from the standard `OTEL_*` variables: it posts spans to the OTLP endpoint only when
 * `OTEL_TRACES_EXPORTER` includes `otlp` beside an endpoint, and installs a flusher and nothing else otherwise.
 *
 * @remarks
 * The service name is `okfit` and the version is this package's own. The layer brings its own `HttpClient` and
 * serialization, so `CliRuntime.main` needs no HTTP service on the platform for it. It keeps the CLI's logger: core's
 * OTLP logger merges with the loggers already installed.
 *
 * A telemetry setting that cannot be read (an endpoint that is not a URL, a delay that is not a number) turns
 * telemetry off for the run instead of failing it: core builds the exporter with `Effect.orDie`, and `CliRuntime.main`
 * builds this layer before the program, so a defect would stop the command. The run proceeds and stderr gets one
 * line that names the variable and never its value. `CliRuntime.main` reads nothing from this layer, so the fallback
 * is an empty layer. The fallback replaces the whole of `Otlp.layerFromConfig`, so it drops all three signals'
 * exporters: a logs or metrics exporter that had already built goes with the traces one.
 *
 * The kit's `TelemetryRedaction.layer` wraps the whole of it, so a failed span exports the error's tag where it would
 * export the message and the stack trace, and the OTLP logger gets the redacted cause. The CLI's own stderr is
 * unchanged.
 *
 * @internal
 */
export const layer: Layer.Layer<never> = TelemetryRedaction.layer(
	exporter.pipe(
		Layer.catchCause((cause) =>
			Cause.hasInterruptsOnly(cause) ? Layer.empty : Layer.effectDiscard(Console.error(telemetryOffLine(cause))),
		),
	),
);
