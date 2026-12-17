import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";

/**
 * The platform a telemetry test runs on: the Node services that spawn the child, and the loopback `HttpServer` the
 * kit's `OtlpCollector` serves on. Provide it once per test: each provide builds its own server, and a collector holds
 * its server's one handler.
 */
export const TelemetryPlatform = Layer.merge(NodeServices.layer, NodeHttpServer.layerTest);
