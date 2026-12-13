/**
 * @module-tag unit
 */

// The language server provides its own logger, and `telemetry.ts` builds the exporter on a runtime of its own
// (`ProcessTelemetry`) whose logger set starts as Effect's default one: the default logger and the tracer logger. The
// OTLP logger merges with whatever set it finds, so the server's loggers are handed to `ProcessTelemetry.make` as
// `loggers`. This builds the two layers in the order `main.ts` provides them, with logs exported to the kit's
// loopback `OtlpCollector`, and holds what the built set does. It also fails a span inside the built layer and holds what was
// exported: the layer is wrapped in the kit's `TelemetryRedaction.layer`, and dropping that wrap exports the message.

import { NodeHttpServer } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { OtlpCollector } from "@effected/plugin/testing";
import { Data, Effect, Layer, Logger, References } from "effect";
import { serverLogger, serverLoggers } from "../src/internal/serverLogger.js";

/** The variables that turn the traces and logs exporters on for a collector at `url`, with a delay that never fires. */
const exportEnv = (url: string): Record<string, string> => ({
	OTEL_EXPORTER_OTLP_ENDPOINT: url,
	OTEL_TRACES_EXPORTER: "otlp",
	OTEL_LOGS_EXPORTER: "otlp",
	OTEL_BSP_SCHEDULE_DELAY: "600000",
	OTEL_BLRP_SCHEDULE_DELAY: "600000",
});

/** The path the failing probe span's message holds. */
const SECRET_PATH = "/secret/dir/okfit.toml";

/** A failure whose message holds a path, as a real error's message can. */
class ProbeFailure extends Data.TaggedError("ProbeFailure")<{ readonly message: string }> {}

/** Sets `env` on `process.env` for the scope and puts the earlier values back when it closes. */
const scopedEnv = (env: Record<string, string>) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
			Object.assign(process.env, env);
			return saved;
		}),
		(saved) =>
			Effect.sync(() => {
				for (const [key, value] of Object.entries(saved)) {
					if (value === undefined) delete process.env[key];
					else process.env[key] = value;
				}
			}),
	);

// One test, because `ProcessTelemetry` builds its exporter once per process.
describe("the language server's loggers when logs are exported", () => {
	// Catches: the exporter replacing the server's logger with Effect's default set. Without `serverLogger` beneath the
	// exporter, the set is the default logger, the tracer logger and the OTLP logger: the server's logger is gone, and
	// the tracer logger turns every log line written inside a span into a span event carrying the message.
	it.live("keeps the server's logger and turns no log line inside a span into a span event", () =>
		Effect.gen(function* () {
			const collector = yield* OtlpCollector.make;
			yield* scopedEnv(exportEnv(collector.endpoint));
			// Imported after the variables are set: the exporter reads them when its layer builds.
			const { telemetry } = yield* Effect.promise(() => import("../src/telemetry.js"));

			const loggers = yield* Effect.scoped(
				Effect.gen(function* () {
					const set = yield* References.CurrentLoggers;
					yield* Effect.logInfo("LOG-INSIDE-A-SPAN").pipe(Effect.withSpan("Probe.span"));
					yield* Effect.fail(new ProbeFailure({ message: `cannot read ${SECRET_PATH}` })).pipe(
						Effect.withSpan("Probe.failing"),
						Effect.ignore,
					);
					return set;
				}).pipe(
					Effect.provide(Layer.empty.pipe(Layer.provideMerge(telemetry.layer), Layer.provideMerge(serverLogger))),
				),
			);

			// The set is exactly the server's logger and the OTLP one, so an empty `serverLogger` fails here as well.
			assert.strictEqual(loggers.size, 2, "the set is not the server's logger and the OTLP logger");
			assert.isFalse(loggers.has(Logger.defaultLogger), "the default logger replaced the server's");
			assert.isFalse(loggers.has(Logger.tracerLogger), "the tracer logger is installed");
			// The server's own logger is in the set as it was handed over, not as a redacting copy of it: the redaction
			// rewrites the loggers its own layer adds, so the server's stderr keeps the full cause.
			assert.isTrue(
				serverLoggers.every((logger) => loggers.has(logger)),
				"the server's logger is not the one in the set",
			);
			// The layer was released when the scope closed, which flushed what it held.
			const exported = yield* collector.spans;
			const span = exported.find((candidate) => candidate.name === "Probe.span");
			assert.isDefined(span);
			assert.deepStrictEqual(span?.events ?? [], []);
			assert.include(JSON.stringify(yield* collector.logs), "LOG-INSIDE-A-SPAN");
			// The redaction is wired: the failed span exports the error's tag where it would export the message, and
			// nothing the collector received holds the path.
			const failing = exported.find((candidate) => candidate.name === "Probe.failing");
			assert.strictEqual(failing?.status.message, "ProbeFailure");
			assert.notInclude(JSON.stringify(yield* collector.requests), SECRET_PATH);
		}).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
	);
});
