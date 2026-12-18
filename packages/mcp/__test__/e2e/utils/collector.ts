import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { OtlpCollector } from "@effected/plugin/testing";
import { Layer } from "effect";

/**
 * The platform a telemetry test runs on: the Node services that spawn the child, and the loopback `HttpServer` the
 * kit's `OtlpCollector` serves on. Provide it once per test: each provide builds its own server, and a collector holds
 * its server's one handler. `OtlpCollector.refusingEndpoint()` builds its own server from the same layer.
 */
export const TelemetryPlatform = Layer.merge(NodeServices.layer, OtlpCollector.layerServer(NodeHttpServer.layerTest));
