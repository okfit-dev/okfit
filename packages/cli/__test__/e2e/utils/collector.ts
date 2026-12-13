import type { OtlpExportedSpan } from "@effected/plugin/testing";

/** One request the kit's `OtlpCollector` kept: the path it was posted to and its decoded JSON body. */
export interface CollectedRequest {
	readonly url: string;
	readonly body: unknown;
}

/**
 * What the kit's `OtlpExportedSpan` does not carry: the span's resource, which the OTLP payload holds once per export.
 * `OtlpCollector.spans` answers the rest (name, ids, attributes, status, events).
 */
export interface SpanDetail {
	readonly serviceName: string | undefined;
	readonly serviceVersion: string | undefined;
}

/** A span the collector read, with the resource it was exported under. */
export type DetailedSpan = OtlpExportedSpan & SpanDetail;

interface OtlpAttribute {
	readonly key: string;
	readonly value?: { readonly stringValue?: unknown };
}

interface OtlpTraces {
	readonly resourceSpans?: ReadonlyArray<{
		readonly resource?: { readonly attributes?: ReadonlyArray<OtlpAttribute> };
		readonly scopeSpans?: ReadonlyArray<{ readonly spans?: ReadonlyArray<{ readonly spanId?: string }> }>;
	}>;
}

/** A string attribute of a resource, or `undefined` when it is absent or not a string. */
const resourceString = (attributes: ReadonlyArray<OtlpAttribute> | undefined, key: string): string | undefined => {
	const value = attributes?.find((attribute) => attribute.key === key)?.value?.stringValue;
	return typeof value === "string" ? value : undefined;
};

/**
 * Joins the kit's spans with the `service.name` and `service.version` of the resource each was exported under, by span
 * id, read from the same collector's `requests`. A span the payload does not place gets `undefined` for both.
 */
export const withResource = (
	spans: ReadonlyArray<OtlpExportedSpan>,
	requests: ReadonlyArray<CollectedRequest>,
): ReadonlyArray<DetailedSpan> => {
	const details = new Map<string, SpanDetail>();
	for (const request of requests.filter((one) => one.url.endsWith("/v1/traces"))) {
		for (const resourceSpan of (request.body as OtlpTraces).resourceSpans ?? []) {
			const detail: SpanDetail = {
				serviceName: resourceString(resourceSpan.resource?.attributes, "service.name"),
				serviceVersion: resourceString(resourceSpan.resource?.attributes, "service.version"),
			};
			for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
				for (const span of scopeSpan.spans ?? []) {
					if (span.spanId !== undefined) details.set(span.spanId, detail);
				}
			}
		}
	}
	return spans.map((span) => ({
		...span,
		serviceName: details.get(span.spanId)?.serviceName,
		serviceVersion: details.get(span.spanId)?.serviceVersion,
	}));
};
