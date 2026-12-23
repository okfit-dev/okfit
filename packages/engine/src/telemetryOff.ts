/**
 * The one line a front end writes to stderr when its telemetry exporter could not be built.
 *
 * @packageDocumentation
 */

import { Cause, Config, Schema } from "effect";

/**
 * Every variable `Otlp.layerFromConfig` and the signal layers it builds (`OtlpTracer`, `OtlpMetrics`, `OtlpLogger`,
 * `OtlpResource`, and the shared `internal/otlpEnv`) read through `Config`, as of effect 4.2.2: the literal names in
 * `node_modules/effect/src/observability/*.ts` and the three `<SIGNAL>` expansions of `OTEL_<SIGNAL>_EXPORTER` and
 * `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` / `_HEADERS` / `_COMPRESSION` / `_TIMEOUT`. A name outside this set never
 * reaches the line.
 */
const OTEL_VARIABLES: ReadonlySet<string> = new Set([
	"OTEL_SDK_DISABLED",
	"OTEL_SERVICE_NAME",
	"OTEL_SERVICE_VERSION",
	"OTEL_RESOURCE_ATTRIBUTES",
	"OTEL_EXPORTER_OTLP_ENDPOINT",
	"OTEL_EXPORTER_OTLP_HEADERS",
	"OTEL_EXPORTER_OTLP_COMPRESSION",
	"OTEL_EXPORTER_OTLP_TIMEOUT",
	...["TRACES", "METRICS", "LOGS"].flatMap((signal) => [
		`OTEL_${signal}_EXPORTER`,
		`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`,
		`OTEL_EXPORTER_OTLP_${signal}_HEADERS`,
		`OTEL_EXPORTER_OTLP_${signal}_COMPRESSION`,
		`OTEL_EXPORTER_OTLP_${signal}_TIMEOUT`,
	]),
	"OTEL_BSP_EXPORT_TIMEOUT",
	"OTEL_BSP_SCHEDULE_DELAY",
	"OTEL_BSP_MAX_EXPORT_BATCH_SIZE",
	"OTEL_BSP_MAX_QUEUE_SIZE",
	"OTEL_TRACES_SAMPLER",
	"OTEL_TRACES_SAMPLER_ARG",
	"OTEL_BLRP_EXPORT_TIMEOUT",
	"OTEL_BLRP_SCHEDULE_DELAY",
	"OTEL_BLRP_MAX_EXPORT_BATCH_SIZE",
	"OTEL_BLRP_MAX_QUEUE_SIZE",
	"OTEL_METRIC_EXPORT_TIMEOUT",
	"OTEL_METRIC_EXPORT_INTERVAL",
	"OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
]);

/**
 * The variable a `Config` read failed on: the first path element of the schema issue inside a `ConfigError` defect,
 * read from the failure's structure and never from rendered text, and only when it is one of {@link OTEL_VARIABLES}.
 */
const failedVariable = (cause: Cause.Cause<unknown>): string | undefined => {
	for (const reason of cause.reasons) {
		const failure = Cause.isDieReason(reason) ? reason.defect : Cause.isFailReason(reason) ? reason.error : undefined;
		if (!(failure instanceof Config.ConfigError) || !Schema.isSchemaError(failure.cause)) continue;
		const issue = failure.cause.issue;
		const name = issue._tag === "Pointer" ? issue.path[0] : undefined;
		if (typeof name === "string" && OTEL_VARIABLES.has(name)) return name;
	}
	return undefined;
};

/**
 * The line a front end writes to stderr when its telemetry exporter failed to build, so the run goes on without
 * telemetry instead of failing: `okfit: telemetry is off: OTEL_X is not valid`, or
 * `okfit: telemetry is off: the exporter could not start` when no variable is at fault.
 *
 * @remarks
 * Core builds the exporter with `Effect.orDie`, so a variable it cannot read (an endpoint that is not a URL, a delay
 * that is not a number) arrives as a `ConfigError` defect. The variable is named from that error's structure, the
 * first element of its schema issue's path, and only when it is one of the `OTEL_*` names core's exporter layers read
 * (a closed list taken from the installed effect source). A cause that is not a `ConfigError` on one of those
 * variables (an exporter that failed for another reason, or a read of a variable the exporter does not read) blames no
 * variable: the line then says `the exporter could not start`. It never carries the variable's value. A value cannot
 * name a variable: the name comes from the config key, never from text, so the worst a hostile value can do is fail
 * the read of a real variable, which the line then names. It writes
 * nothing itself and is free of `effect/observability`: each entry point wraps its own exporter layer and writes the
 * line to its own stderr.
 *
 * @param cause - The cause the exporter layer failed with.
 *
 * @public
 */
export const telemetryOffLine = (cause: Cause.Cause<unknown>): string => {
	const variable = failedVariable(cause);
	return variable === undefined
		? "okfit: telemetry is off: the exporter could not start"
		: `okfit: telemetry is off: ${variable} is not valid`;
};
