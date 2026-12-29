/**
 * @module-tag unit
 */

// `telemetry.ts` wraps the exporter layer in the kit's `TelemetryRedaction.layer`, so a failed span exports the error's
// tag where it would export the message. The e2e suite pins this against the built bin, which a source edit does not
// rebuild, so this builds the exported layer from source against the kit's loopback `OtlpCollector`, fails a span whose
// message holds a path, and holds what the collector received. (The same shape as the MCP server's unit test.)

import { NodeHttpServer } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { OtlpCollector } from "@effected/plugin/testing";
import { Data, Effect } from "effect";
import { scopedEnv } from "./utils/scopedEnv.js";

/** The path the failing probe span's message holds. */
const SECRET_PATH = "/secret/dir/okfit.toml";

/** A failure whose message holds a path, as a real error's message can. */
class ProbeFailure extends Data.TaggedError("ProbeFailure")<{ readonly message: string }> {}

describe("the CLI's exported telemetry", () => {
	// Catches: the telemetry layer losing its `TelemetryRedaction.layer` wrap, which exports the error's message (and so
	// the path) in the failed span's status.
	it.live("exports a failed span with the error's tag and no message or path", () =>
		Effect.gen(function* () {
			const collector = yield* OtlpCollector.make;
			yield* scopedEnv({
				OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
				OTEL_TRACES_EXPORTER: "otlp",
				OTEL_BSP_SCHEDULE_DELAY: "600000",
			});
			const { layer } = yield* Effect.promise(() => import("../src/telemetry.js"));

			yield* Effect.fail(new ProbeFailure({ message: `cannot read ${SECRET_PATH}` })).pipe(
				Effect.withSpan("Probe.failing"),
				Effect.ignore,
				Effect.provide(layer),
				Effect.scoped,
			);

			// The layer was released when the scope closed, which flushed what it held.
			const failing = (yield* collector.spans).find((candidate) => candidate.name === "Probe.failing");
			assert.isDefined(failing);
			assert.strictEqual(failing?.status.message, "ProbeFailure");
			assert.notInclude(JSON.stringify(yield* collector.requests), SECRET_PATH);
		}).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
	);
});
