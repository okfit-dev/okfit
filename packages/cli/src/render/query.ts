import { UntrustedText } from "@effected/kit";
import { Timestamp } from "@okfit/core";
import type { ConceptSummary, QueryLink, QueryNeighbor, TrustDrift } from "@okfit/engine";
import { Schema } from "effect";

/**
 * One line per concept: `<id>  <status>  <trust>  <type>  <title>`. The trust
 * cell is `drifted` when the concept's human verification no longer binds,
 * otherwise its tier, with `,code-changed` appended when a file it cites changed since, and `,stale` appended once `stale_after` has passed, or
 * `,malformed-stale_after` (one token) when `stale_after` cannot be read. A
 * `fresh` or `unknown` staleness appends nothing. `items` arrive already sorted
 * by id (`ConceptQuery.list`), so this never re-sorts.
 *
 * @internal
 */
export const humanQueryList = (items: ReadonlyArray<ConceptSummary>): ReadonlyArray<string> =>
	items.map((item) => {
		const mark = item.stale ? ",stale" : item.staleness === "malformed" ? ",malformed-stale_after" : "";
		const trust = `${item.integrity === "drifted" ? "drifted" : item.tier}${item.cited === "changed" ? ",code-changed" : ""}${mark}`;
		return `${item.id}  ${statusText(item)}  ${trust}  ${item.type}  ${item.title}`;
	});

/** The status as text: `unknown(<raw>)` for a status outside the vocabulary, else the status. @internal */
export const statusText = (summary: ConceptSummary): string =>
	summary.status === "unknown" && summary.raw_status !== null ? `unknown(${summary.raw_status})` : summary.status;

const integrityLine = (summary: ConceptSummary, drift: TrustDrift | null): string => {
	if (summary.integrity !== "drifted") return `integrity: ${summary.integrity}`;
	if (drift === null) return "integrity: drifted";
	const edit =
		drift.edited_by === null || drift.edited_at === null ? "" : `; edited by ${drift.edited_by} at ${drift.edited_at}`;
	return `integrity: drifted (${drift.reason}${edit})`;
};

/** `cited code: <state>`, with the cited values whose files changed; no line when there is nothing to say of any file. */
const citedLines = ({ cited }: ConceptSummary, changed: ReadonlyArray<string>): ReadonlyArray<string> =>
	cited === "none"
		? []
		: [
				`cited code: ${cited}${changed.length === 0 ? "" : ` (${changed.map((value) => UntrustedText.line(value)).join(", ")})`}`,
			];

/**
 * `<N> concepts in <root>` (`1 concept` for one) — the one-line stderr summary.
 *
 * @internal
 */
export const queryListSummary = (total: number, root: string): string =>
	`${total} ${total === 1 ? "concept" : "concepts"} in ${root}`;

/**
 * The bare id, then `key: value` lines (including `staleness:`, the same word
 * the JSON carries: `fresh`, `stale`, `unknown` or `malformed`), one `verified:`
 * line per attestation, then the outgoing links.
 *
 * @internal
 */
export const humanQueryGet = (input: {
	readonly summary: ConceptSummary;
	readonly drift: TrustDrift | null;
	/** The cited values whose files changed since the concept was verified. */
	readonly changed?: ReadonlyArray<string>;
	readonly verified: ReadonlyArray<{ readonly by: string; readonly at: typeof Timestamp.Type }>;
	readonly links: ReadonlyArray<QueryLink>;
	/** The current replacement of a deprecated concept; a `replacement:` line only when non-null. */
	readonly replacement?: string | null;
}): ReadonlyArray<string> => {
	const { summary } = input;
	return [
		summary.id,
		`type: ${summary.type}`,
		`title: ${summary.title}`,
		`status: ${statusText(summary)}`,
		...(input.replacement === undefined || input.replacement === null ? [] : [`replacement: ${input.replacement}`]),
		`tier: ${summary.tier}`,
		integrityLine(summary, input.drift),
		...citedLines(summary, input.changed ?? []),
		`staleness: ${summary.staleness}`,
		`tags: ${summary.tags.length === 0 ? "(none)" : summary.tags.join(", ")}`,
		`path: ${summary.path}`,
		...input.verified.map((entry) => `verified: ${entry.by} at ${Schema.encodeSync(Timestamp)(entry.at)}`),
		"links:",
		...(input.links.length === 0
			? ["  (none)"]
			: input.links.map((link) => {
					const detail = [link.kind, link.source, ...(link.field === undefined ? [] : [link.field])].join(", ");
					return `  -> ${link.to} (${detail})`;
				})),
	];
};

/**
 * `outgoing:` then `incoming:`, each a list of `->`/`<-` lines or `(none)`.
 *
 * @internal
 */
export const humanQueryNeighbors = (input: {
	readonly outgoing: ReadonlyArray<QueryNeighbor>;
	readonly incoming: ReadonlyArray<QueryNeighbor>;
	/** The bundle the concept is in: a neighbour in another bundle is written `<bundle>:<id>`, the form a reference takes. */
	readonly bundle?: string;
}): ReadonlyArray<string> => {
	const name = (n: QueryNeighbor): string =>
		n.bundle === undefined || n.bundle === input.bundle ? n.id : `${n.bundle}:${n.id}`;
	return [
		"outgoing:",
		...(input.outgoing.length === 0 ? ["  (none)"] : input.outgoing.map((n) => `  -> ${name(n)} (${n.kind})`)),
		"incoming:",
		...(input.incoming.length === 0 ? ["  (none)"] : input.incoming.map((n) => `  <- ${name(n)} (${n.kind})`)),
	];
};
