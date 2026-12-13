import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import type { OtlpExportedSpan } from "@effected/plugin/testing";
import { Layer } from "effect";

/**
 * The platform a telemetry test runs on: the Node services that spawn the child, and the loopback `HttpServer` the
 * kit's `OtlpCollector` serves on. Provide it once per test: each provide builds its own server, and a collector holds
 * its server's one handler.
 */
export const TelemetryPlatform = Layer.merge(NodeServices.layer, NodeHttpServer.layerTest);

/** One request the kit's `OtlpCollector` kept: the path it was posted to and its decoded JSON body. */
export interface CollectedRequest {
	readonly url: string;
	readonly body: unknown;
}

/**
 * What the kit's `OtlpExportedSpan` does not carry: the resource the span was exported under, its kind (`1` internal, `2` server, `3` client; `0` or absent unspecified) and when it began and
 * ended, nanoseconds since the epoch, as the exporter sent them. `OtlpCollector.spans` answers the rest (name, ids,
 * attributes, status, events).
 */
export interface SpanDetail {
	readonly serviceName: string | undefined;
	readonly serviceVersion: string | undefined;
	readonly kind: number;
	readonly startNanos: bigint;
	readonly endNanos: bigint;
}

/** A span the collector read, with its {@link SpanDetail}. */
export type DetailedSpan = OtlpExportedSpan & SpanDetail;

/** The URL of a loopback port nothing listens on: a collector that is down (connection refused). */
export const closedCollectorUrl = async (): Promise<string> => {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return `http://127.0.0.1:${port}`;
};

interface OtlpAttribute {
	readonly key: string;
	readonly value?: { readonly stringValue?: unknown };
}

interface OtlpSpan {
	readonly name: string;
	readonly spanId?: string;
	readonly kind?: number;
	readonly startTimeUnixNano: string;
	readonly endTimeUnixNano: string;
}

interface OtlpTraces {
	readonly resourceSpans?: ReadonlyArray<{
		readonly resource?: { readonly attributes?: ReadonlyArray<OtlpAttribute> };
		readonly scopeSpans?: ReadonlyArray<{ readonly spans?: ReadonlyArray<OtlpSpan> }>;
	}>;
}

/** The `resourceSpans` of every `/v1/traces` request, in arrival order. */
const resourceSpansOf = (requests: ReadonlyArray<CollectedRequest>) =>
	requests
		.filter((request) => request.url.endsWith("/v1/traces"))
		.flatMap((request) => (request.body as OtlpTraces).resourceSpans ?? []);

/** A string attribute of a resource, or `undefined` when it is absent or not a string. */
const resourceString = (attributes: ReadonlyArray<OtlpAttribute> | undefined, key: string): string | undefined => {
	const value = attributes?.find((attribute) => attribute.key === key)?.value?.stringValue;
	return typeof value === "string" ? value : undefined;
};

/**
 * Joins the kit's spans with their {@link SpanDetail} by span id, read from the same collector's `requests`. Every span the kit
 * read came from one of those requests, so a span with no detail is a defect.
 */
export const withDetail = (
	spans: ReadonlyArray<OtlpExportedSpan>,
	requests: ReadonlyArray<CollectedRequest>,
): ReadonlyArray<DetailedSpan> => {
	const details = new Map<string, SpanDetail>();
	for (const resourceSpan of resourceSpansOf(requests)) {
		const serviceName = resourceString(resourceSpan.resource?.attributes, "service.name");
		const serviceVersion = resourceString(resourceSpan.resource?.attributes, "service.version");
		for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
			for (const span of scopeSpan.spans ?? []) {
				if (span.spanId === undefined) continue;
				details.set(span.spanId, {
					serviceName,
					serviceVersion,
					kind: span.kind ?? 0,
					startNanos: BigInt(span.startTimeUnixNano),
					endNanos: BigInt(span.endTimeUnixNano),
				});
			}
		}
	}
	return spans.map((span) => {
		const detail = details.get(span.spanId);
		if (detail === undefined) throw new Error(`span ${span.name} (${span.spanId}) is in no /v1/traces request`);
		return { ...span, ...detail };
	});
};

/**
 * Every span in the `/v1/traces` requests as the exporter sent it, name and all, before the reduction the kit makes: a
 * test that must see the whole span (status, events and links included) scans these.
 */
export const rawSpans = (requests: ReadonlyArray<CollectedRequest>): ReadonlyArray<{ readonly name: string }> =>
	resourceSpansOf(requests).flatMap((resourceSpan) =>
		(resourceSpan.scopeSpans ?? []).flatMap((scopeSpan) => scopeSpan.spans ?? []),
	);
