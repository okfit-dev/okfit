import type { LoadedConcept } from "@okfit/core";
import { Derive, DerivedStatus, GraphNodeKind, Staleness } from "@okfit/core";
import { Schema } from "effect";
import { CitedState } from "../cited/signal.js";
import type { ConceptSignal } from "../provenance/Trust.js";
import { DriftReason } from "../provenance/Trust.js";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";
import { JsonBundle, JsonConfigSource, SetDiagnosticsField, copyConfigSources } from "./json.js";

/** The two keys every query envelope gains for a run over a bundle set; both are omitted otherwise. */
const SET_FIELDS = {
	bundles: Schema.optionalKey(Schema.Array(JsonBundle)),
	config_sources: Schema.optionalKey(Schema.Array(JsonConfigSource)),
} as const;

/** The envelope's optional set keys from a builder's input. */
const setKeys = (input: {
	readonly bundles?: ReadonlyArray<JsonBundle>;
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
}) => ({
	...(input.bundles === undefined ? {} : { bundles: input.bundles }),
	...(input.configSources === undefined ? {} : { config_sources: copyConfigSources(input.configSources) }),
});

/**
 * Why a human verification no longer binds, as the wire reports it. `edited_by`
 * and `edited_at` are the latest human entry's actor and instant, `null` when
 * the drift has no such entry to name.
 *
 * @public
 */
export const TrustDrift = Schema.Struct({
	reason: DriftReason,
	edited_by: Schema.NullOr(Schema.String),
	edited_at: Schema.NullOr(Schema.String),
});
/** @public */
export type TrustDrift = typeof TrustDrift.Type;

/** The shape every list-like query result carries: identity plus the trust signal (N-16). @public */
export const ConceptSummary = Schema.Struct({
	id: Schema.String,
	type: Schema.String,
	title: Schema.String,
	description: Schema.NullOr(Schema.String),
	status: DerivedStatus,
	/** The `status` as written, as text, when the derived status is `unknown` (OKF 0.3 section 5.4); `null` otherwise. */
	raw_status: Schema.NullOr(Schema.String),
	tags: Schema.Array(Schema.String),
	path: Schema.String,
	tier: Schema.Literals(["unverified", "machine-confirmed", "human-reviewed"]),
	integrity: Schema.Literals(["current", "drifted", "none"]),
	/** What the files the concept cites say of its human verification, beside `integrity`, which is about its own text. */
	cited: CitedState,
	stale: Schema.Boolean,
	/** `Derive.staleness`: `malformed` is an unreadable `stale_after`, never fresh and never stale (OKF 0.3 section 5.5). */
	staleness: Staleness,
	/** The bundle the concept is in; present on every concept of a run over a bundle set. */
	bundle: Schema.optionalKey(Schema.String),
});
/** @public */
export type ConceptSummary = typeof ConceptSummary.Type;

/** `Derive.rawStatus` when the derived status is `unknown`, else `null` (OKF 0.3 section 5.4: show the raw value). @public */
export const rawStatusOf = (concept: LoadedConcept): string | null =>
	Derive.status(concept.frontmatter) === "unknown" ? (Derive.rawStatus(concept.frontmatter) ?? null) : null;

/** Project one loaded concept and its two signals into its summary; `bundle` names the bundle it is in. @public */
export const toConceptSummary = (
	concept: LoadedConcept,
	signal: ConceptSignal,
	cited: CitedState,
	bundle?: string,
): ConceptSummary => ({
	id: concept.id,
	type: concept.frontmatter.type,
	title: Derive.title(concept),
	description: concept.frontmatter.description ?? null,
	status: Derive.status(concept.frontmatter),
	raw_status: rawStatusOf(concept),
	tags: [...(concept.frontmatter.tags ?? [])],
	path: concept.path,
	tier: signal.tier,
	integrity: signal.integrity,
	cited,
	stale: signal.stale,
	staleness: signal.staleness,
	...(bundle === undefined ? {} : { bundle }),
});

/**
 * The signal `Trust.signals` computed for a concept id. Every loaded concept has
 * one, so a missing entry is a defect (the map and the bundle disagree), and this
 * dies with a message naming the id rather than casting `undefined` through.
 *
 * @public
 */
export const signalFor = (signals: ReadonlyMap<string, ConceptSignal>, id: string): ConceptSignal => {
	const signal = signals.get(id);
	if (signal === undefined) throw new Error(`no trust signal computed for concept "${id}"`);
	return signal;
};

/** The wire drift of a signal, or `null` when its integrity is not drifted. @public */
export const toTrustDrift = (signal: ConceptSignal): TrustDrift | null =>
	signal.drift === undefined
		? null
		: {
				reason: signal.drift.reason,
				edited_by: signal.drift.editedBy ?? null,
				edited_at: signal.drift.editedAt ?? null,
			};

/** `okfit query list --format json`'s envelope, schema 1, snake_case. @public */
export const QueryListEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	/** The findings of the set itself, when it has some (see `SetDiagnosticsField`). */
	diagnostics: SetDiagnosticsField,
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	total: Schema.Int,
	items: Schema.Array(ConceptSummary),
	...SET_FIELDS,
});
/** @public */
export type QueryListEnvelope = typeof QueryListEnvelope.Type;

/** One outgoing link of a concept, as `okfit query get` reports it. @public */
export const QueryLink = Schema.Struct({
	to: Schema.String,
	kind: GraphNodeKind,
	source: Schema.Literals(["body", "frontmatter"]),
	field: Schema.optionalKey(Schema.String),
});
/** @public */
export type QueryLink = typeof QueryLink.Type;

/** `okfit query get --format json`'s envelope, schema 1, snake_case. @public */
export const QueryGetEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	concept: Schema.Struct({
		...ConceptSummary.fields,
		drift: Schema.NullOr(TrustDrift),
		/** The cited values, as written, whose files changed since the concept was verified. */
		cited_changed: Schema.Array(Schema.String),
		/** The concept that replaces a deprecated one (OKF 0.3 section 5.4), or `null`. */
		replacement: Schema.NullOr(Schema.String),
		frontmatter: Schema.Record(Schema.String, Schema.Unknown),
		links: Schema.Array(QueryLink),
	}),
	...SET_FIELDS,
});
/** @public */
export type QueryGetEnvelope = typeof QueryGetEnvelope.Type;

/**
 * One neighbour of a concept; `summary` is `null` for a non-concept node. `bundle` is the bundle the node is in, present
 * on every neighbour of a run over a bundle set.
 *
 * @public
 */
export const QueryNeighbor = Schema.Struct({
	id: Schema.String,
	kind: GraphNodeKind,
	summary: Schema.NullOr(ConceptSummary),
	bundle: Schema.optionalKey(Schema.String),
});
/** @public */
export type QueryNeighbor = typeof QueryNeighbor.Type;

/** `okfit query neighbors --format json`'s envelope, schema 1, snake_case. @public */
export const QueryNeighborsEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	id: Schema.String,
	/** The bundle `id` is in; present for a run over a bundle set. */
	bundle: Schema.optionalKey(Schema.String),
	outgoing: Schema.Array(QueryNeighbor),
	incoming: Schema.Array(QueryNeighbor),
	...SET_FIELDS,
});
/** @public */
export type QueryNeighborsEnvelope = typeof QueryNeighborsEnvelope.Type;

/** Build the list envelope; `items` is the already-paged, already-sorted summaries. @public */
export const queryListEnvelope = (input: {
	readonly okfitVersion: string;
	readonly total: number;
	readonly items: ReadonlyArray<ConceptSummary>;
	readonly distribution?: Distribution;
	readonly bundles?: ReadonlyArray<JsonBundle>;
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
}): QueryListEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	total: input.total,
	items: input.items,
	...setKeys(input),
});

/** Build the get envelope from a summary, the raw frontmatter and the outgoing links. @public */
export const queryGetEnvelope = (input: {
	readonly okfitVersion: string;
	readonly concept: ConceptSummary;
	readonly drift: TrustDrift | null;
	readonly citedChanged: ReadonlyArray<string>;
	/** The current replacement of a deprecated concept; omitted reads as `null`. */
	readonly replacement?: string | null;
	readonly frontmatter: Readonly<Record<string, unknown>>;
	readonly links: ReadonlyArray<QueryLink>;
	readonly distribution?: Distribution;
	readonly bundles?: ReadonlyArray<JsonBundle>;
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
}): QueryGetEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	concept: {
		...input.concept,
		drift: input.drift,
		cited_changed: input.citedChanged,
		replacement: input.replacement ?? null,
		frontmatter: input.frontmatter,
		links: input.links,
	},
	...setKeys(input),
});

/** Build the neighbors envelope. @public */
export const queryNeighborsEnvelope = (input: {
	readonly okfitVersion: string;
	readonly id: string;
	/** The bundle `id` is in, for a run over a bundle set. */
	readonly bundle?: string;
	readonly outgoing: ReadonlyArray<QueryNeighbor>;
	readonly incoming: ReadonlyArray<QueryNeighbor>;
	readonly distribution?: Distribution;
	readonly bundles?: ReadonlyArray<JsonBundle>;
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
}): QueryNeighborsEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	id: input.id,
	...(input.bundle === undefined ? {} : { bundle: input.bundle }),
	outgoing: input.outgoing,
	incoming: input.incoming,
	...setKeys(input),
});
