import type {
	Actor,
	DiagnosticSeverity,
	LoadedBundle,
	LoadedConcept,
	OkfitConfig,
	Staleness,
	TrustTier,
	Verification,
} from "@okfit/core";
import {
	Actor as ActorNS,
	Check,
	Concept,
	Derive,
	Diagnostic,
	DiagnosticRange,
	Facts,
	INTEGRITY_KEY,
	Timestamp,
} from "@okfit/core";
import { DateTime, Effect, Result, Schema } from "effect";
import type { Digest } from "effect/crypto";
import type { ContentUnhashableError } from "./Canonical.js";
import { Derivation } from "./Derivation.js";

const encodeAt = Schema.encodeSync(Timestamp);

/**
 * Whether a concept's human verification still covers its content: `none` (no
 * `human:` entry in `verified`), `current` (the latest human entry is bound by
 * `x-okfit-integrity.verified` and the content digest still matches), or `drifted`.
 *
 * @public
 */
export type IntegrityState = "current" | "drifted" | "none";

/**
 * Why a human verification no longer binds: the content changed, the entry has
 * no `x-okfit-integrity.verified` binding, a later human entry is not the bound one, the
 * bound actor fails a non-empty `[actors].humans` allow-list, the bound entry
 * was made before the last change to the content (`at` earlier than
 * `generated.at`, OKF 0.3 §5.3, so it is no longer a current event), or the
 * content cannot be hashed at all (an unpaired surrogate; okfit#327), so the
 * binding cannot be checked.
 *
 * @public
 */
export const DriftReason = Schema.Literals([
	"content-changed",
	"unbound",
	"entry-superseded",
	"actor-not-allowed",
	"content-unhashable",
	"verified-before-change",
]);
/**
 * The type of {@link (DriftReason:variable)}.
 * @public
 */
export type DriftReason = typeof DriftReason.Type;

/**
 * The trust signal for one concept: its tier, whether its human verification
 * still binds, and staleness. `drift` is present only when `integrity` is
 * `drifted`.
 *
 * @public
 */
export interface ConceptSignal {
	readonly tier: TrustTier;
	readonly integrity: IntegrityState;
	readonly drift?: {
		readonly reason: DriftReason;
		readonly editedBy?: Actor;
		readonly editedAt?: string;
		/** For `content-unhashable`: why, and the offending frontmatter path. */
		readonly unhashable?: { readonly detail: string; readonly path: ReadonlyArray<string | number> };
	};
	readonly stale: boolean;
	/** `Derive.staleness`: `stale` is true only for `stale`; `malformed` is an unreadable `stale_after` (OKF 0.3 §5.5). */
	readonly staleness: Staleness;
}

/** Only `human:` entries bind; machine entries neither bind nor break a binding. */
const latestHumanOf = <E extends { readonly by: Actor; readonly at: DateTime.Utc }>(
	entries: ReadonlyArray<E>,
): E | undefined =>
	entries
		.filter((entry) => ActorNS.isHuman(entry.by))
		.reduce<E | undefined>(
			(latest, entry) =>
				latest === undefined || DateTime.isGreaterThanOrEqualTo(entry.at, latest.at) ? entry : latest,
			undefined,
		);

const latestHuman = (concept: LoadedConcept): Verification | undefined =>
	latestHumanOf(concept.frontmatter.verified ?? []);

/**
 * What the integrity decision reads from a concept: its `verified` entries, the
 * `x-okfit-integrity.verified` binding, and `generated`. Built by {@link Trust.inputOf}.
 *
 * @public
 */
export interface EvaluateInput {
	readonly verified: ReadonlyArray<{ readonly by: Actor; readonly at: DateTime.Utc }>;
	readonly binding: { readonly by: Actor; readonly at: DateTime.Utc; readonly content: string } | undefined;
	readonly generated: { readonly by: Actor; readonly at?: DateTime.Utc } | undefined;
	/** The `[actors].humans` allow-list; empty allows anyone. */
	readonly humans: ReadonlyArray<string>;
}

/** The {@link EvaluateInput} of a concept under an `[actors].humans` allow-list: the one thing of the config the integrity decision reads. */
const inputWith = (concept: LoadedConcept, humans: ReadonlyArray<string>): EvaluateInput => ({
	verified: concept.frontmatter.verified ?? [],
	binding: concept.frontmatter.integrity?.verified,
	generated: concept.frontmatter.generated,
	humans,
});

const inputOf = (concept: LoadedConcept, config: OkfitConfig): EvaluateInput =>
	inputWith(concept, config.actors?.humans ?? []);

/** What the bound-entry rule reads: the `verified` entries and the binding; no allow-list, no `generated`. */
type BoundInput = Pick<EvaluateInput, "verified" | "binding">;

/** The binding when it names the latest human entry; `undefined` when none, unbound or superseded. */
const boundEntry = (input: BoundInput): NonNullable<EvaluateInput["binding"]> | undefined => {
	const latest = latestHumanOf(input.verified);
	const binding = input.binding;
	if (latest === undefined || binding === undefined) return undefined;
	return binding.by === latest.by && DateTime.Equivalence(binding.at, latest.at) ? binding : undefined;
};

/** The editor fields of a `verified-before-change` drift: who stamped the `generated.at` the binding predates. */
const editorOf = (input: EvaluateInput) =>
	input.generated?.at === undefined ? {} : { editedBy: input.generated.by, editedAt: encodeAt(input.generated.at) };

/** OKF 0.3 §5.3: the bound entry is a current event only while its `at` is at or after `generated.at`. */
const boundBeforeChange = (input: EvaluateInput, binding: NonNullable<EvaluateInput["binding"]>): boolean =>
	!Derive.isCurrent({ generated: input.generated }, binding.at);

const needsDigest = (input: EvaluateInput): boolean => {
	const bound = boundEntry(input);
	return bound !== undefined && ActorNS.allowed(bound.by, input.humans) && !boundBeforeChange(input, bound);
};

const evaluate = (
	input: EvaluateInput,
	content: string | undefined,
): { readonly integrity: IntegrityState; readonly drift?: NonNullable<ConceptSignal["drift"]> } => {
	const latest = latestHumanOf(input.verified);
	if (latest === undefined) return { integrity: "none" };
	const binding = input.binding;
	if (binding === undefined) return { integrity: "drifted", drift: { reason: "unbound" } };
	if (boundEntry(input) === undefined) return { integrity: "drifted", drift: { reason: "entry-superseded" } };
	if (!ActorNS.allowed(binding.by, input.humans))
		return { integrity: "drifted", drift: { reason: "actor-not-allowed" } };
	if (boundBeforeChange(input, binding))
		return { integrity: "drifted", drift: { reason: "verified-before-change", ...editorOf(input) } };
	if (content === undefined) throw new Error("Trust.evaluate: a bound verification needs a content digest");
	if (content === binding.content) return { integrity: "current" };
	// A later `generated.at` would have returned `verified-before-change` above, so no editor is known here.
	return { integrity: "drifted", drift: { reason: "content-changed" } };
};

/** What the integrity decision answers: the state, and why it drifted when it did. */
interface Integrity {
	readonly integrity: IntegrityState;
	readonly drift?: NonNullable<ConceptSignal["drift"]>;
}

/**
 * A concept's content digest, or why it cannot be had (an unpaired surrogate, okfit#327). The result of the one effectful
 * step of the integrity decision, so a caller that keeps it keeps the decision's only cost.
 *
 * @public
 */
export type ContentDigest = Result.Result<string, ContentUnhashableError>;

/** The content digest of a concept: the hash a bound verification is checked against. */
const contentDigest = (concept: LoadedConcept): Effect.Effect<ContentDigest, never, Digest.Digest> =>
	Effect.result(Derivation.contentDigest(concept.frontmatter.raw, concept.document.source));

/**
 * The integrity decision for one concept, given its content digest when one is needed ({@link needsDigest}). Pure: the
 * digest is the one input that takes an effect, so the caller supplies it, or none when no human entry is bound.
 */
const decide = (input: EvaluateInput, content: ContentDigest | undefined): Integrity => {
	if (!needsDigest(input)) return evaluate(input, undefined);
	if (content === undefined) throw new Error("Trust.decide: a bound verification needs a content digest");
	if (Result.isFailure(content)) {
		const { detail, path } = content.failure;
		return {
			integrity: "drifted",
			drift: { reason: "content-unhashable", unhashable: { detail, path } },
		} as const;
	}
	return evaluate(input, content.success);
};

/**
 * The integrity decision for one concept, hashing only when a human entry is bound by an allowed actor. It reads no
 * clock and no more of the config than `[actors].humans`, which is why `verified-drift` is a check of the document and
 * the actors alone.
 */
const integrityOf = (input: EvaluateInput, concept: LoadedConcept): Effect.Effect<Integrity, never, Digest.Digest> =>
	Effect.gen(function* () {
		return decide(input, needsDigest(input) ? yield* contentDigest(concept) : undefined);
	});

/**
 * The part of a trust signal that does not read the clock: its tier and its integrity decision. Everything in it is a
 * function of the concept and the `[actors].humans` allow-list (and, for a bound verification, the content digest).
 *
 * @public
 */
export interface SignalParts {
	readonly tier: TrustTier;
	readonly integrity: IntegrityState;
	readonly drift?: NonNullable<ConceptSignal["drift"]>;
}

/** The clock-free {@link SignalParts} of a concept: its tier and its integrity decision, from the digest when one is needed. */
const partsOf = (
	concept: LoadedConcept,
	humans: ReadonlyArray<string>,
	content: ContentDigest | undefined,
): SignalParts => ({
	tier: Derive.trustTier(concept.frontmatter),
	...decide(inputWith(concept, humans), content),
});

/** The whole signal: the clock-free parts, and the staleness at `now`, which is the one thing that reads a clock. */
const withClock = (concept: LoadedConcept, parts: SignalParts, now: DateTime.Utc): ConceptSignal => {
	const staleness = Derive.staleness(concept.frontmatter, now);
	const { tier, ...integrity } = parts;
	return { tier, stale: staleness === "stale", staleness, ...integrity };
};

/** One concept's signal, with no span: `signals` runs it once per concept, and its own span times the whole loop. */
const signalOf = Effect.fnUntraced(function* (concept: LoadedConcept, config: OkfitConfig, now: DateTime.Utc) {
	const humans = config.actors?.humans ?? [];
	const needed = needsDigest(inputWith(concept, humans));
	return withClock(concept, partsOf(concept, humans, needed ? yield* contentDigest(concept) : undefined), now);
});

const signal = Effect.fn("Trust.signal")(function* (concept: LoadedConcept, config: OkfitConfig, now: DateTime.Utc) {
	return yield* signalOf(concept, config, now);
});

const signals = Effect.fn("Trust.signals")(function* (bundle: LoadedBundle, config: OkfitConfig, now: DateTime.Utc) {
	const out = new Map<string, ConceptSignal>();
	for (const [id, concept] of bundle.concepts) out.set(id, yield* signalOf(concept, config, now));
	return out;
});

const messageFor = (concept: LoadedConcept, drift: NonNullable<ConceptSignal["drift"]>): string => {
	const latest = latestHuman(concept);
	const by = latest?.by ?? "a human";
	const at = latest === undefined ? "an unknown time" : encodeAt(latest.at);
	if (drift.reason === "unbound") {
		return `verified by ${by} at ${at}, but no ${INTEGRITY_KEY}.verified binding records what was verified; re-run okfit verify`;
	}
	if (drift.reason === "entry-superseded") {
		return `the latest human verification (${by} at ${at}) is not the one ${INTEGRITY_KEY}.verified binds; re-run okfit verify`;
	}
	const binding = concept.frontmatter.integrity?.verified;
	if (drift.reason === "content-unhashable") {
		const where =
			drift.unhashable === undefined || drift.unhashable.path.length === 0
				? "the frontmatter"
				: drift.unhashable.path.join(".");
		return `${where} cannot be hashed (${drift.unhashable?.detail ?? "not canonicalizable"}), so the verification by ${binding?.by ?? by} cannot be checked; fix the value, then re-run okfit verify`;
	}
	if (drift.reason === "actor-not-allowed") {
		return `verified by ${binding?.by ?? by}, who is not in [actors].humans; a listed human re-runs okfit verify`;
	}
	if (drift.reason === "verified-before-change") {
		return `verified by ${binding?.by ?? by} at ${binding === undefined ? at : encodeAt(binding.at)}, before the last change at ${drift.editedAt ?? "an unknown time"}; re-run okfit verify`;
	}
	if (drift.reason === "content-changed") {
		return `content changed since ${binding?.by ?? by} verified it at ${binding === undefined ? at : encodeAt(binding.at)}; re-run okfit verify`;
	}
	return drift.reason satisfies never;
};

/**
 * Where a `verified-drift` finding points (spec section 6): the offending value for
 * `content-unhashable`, else the binding when one exists, else the latest human `verified` entry -- by its list index when `verified` is a
 * sequence, the key itself when it is a single bare mapping.
 */
const rangePath = (
	concept: LoadedConcept,
	drift: NonNullable<ConceptSignal["drift"]>,
): ReadonlyArray<string | number> => {
	if (drift.unhashable !== undefined && drift.unhashable.path.length > 0) return drift.unhashable.path;
	if (concept.frontmatter.integrity?.verified !== undefined) return [INTEGRITY_KEY, "verified"];
	const latest = latestHuman(concept);
	const index = latest === undefined ? -1 : (concept.frontmatter.verified ?? []).indexOf(latest);
	return index >= 0 ? Concept.entryPath(concept.frontmatter, "verified", index) : ["verified"];
};

/**
 * `okfit verify` refuses drafts, deprecated concepts and an unknown status, so a warning on one could never be cleared
 * (`value-unknown` already warns about the last).
 */
const exempt = (concept: LoadedConcept): boolean => {
	const status = Derive.status(concept.frontmatter);
	return status === "draft" || status === "deprecated" || status === "unknown";
};

/** The binding that still covers the concept, for a check that says something more of a verification that stands. */
const standing = (concept: LoadedConcept, humans: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const input = inputWith(concept, humans);
		if (exempt(concept)) return undefined;
		return (yield* integrityOf(input, concept)).integrity === "current" ? input.binding : undefined;
	});

/** The `verified-drift` finding for a concept whose integrity decision is `drift`; none for a held binding, and none for `verified-before-change`. */
const driftFinding = (
	concept: LoadedConcept,
	drift: ConceptSignal["drift"],
	severity: DiagnosticSeverity,
): Diagnostic | undefined => {
	// core's `verified-before-change` lint is the one reporter of that defect (R31)
	if (drift === undefined || drift.reason === "verified-before-change") return undefined;
	const range = DiagnosticRange.forFrontmatterPath(concept.document, rangePath(concept, drift));
	return Diagnostic.make({
		file: concept.path,
		code: "verified-drift",
		severity,
		message: messageFor(concept, drift),
		...(range === undefined ? {} : { range }),
	});
};

/**
 * The integrity trust signal: whether a human verification still binds the
 * content it covered, and `verified-drift` (the `Trust.check` check) built on it. A signal, not
 * a tamper seal. Named `Trust` so it does not collide with core's `Integrity`
 * schema.
 *
 * @public
 */
export class Trust {
	private constructor() {}
	/** The signal for one concept under `config`; hashes only when a human entry is bound by an allowed actor. */
	static readonly signal: (
		concept: LoadedConcept,
		config: OkfitConfig,
		now: DateTime.Utc,
	) => Effect.Effect<ConceptSignal, never, Digest.Digest> = signal;
	/** The signal for every concept in a bundle, keyed by concept id. */
	static readonly signals: (
		bundle: LoadedBundle,
		config: OkfitConfig,
		now: DateTime.Utc,
	) => Effect.Effect<Map<string, ConceptSignal>, never, Digest.Digest> = signals;
	/** Pure integrity decision; no hashing. `content` may be `undefined` only when {@link Trust.needsDigest} is false. */
	static readonly evaluate: (
		input: EvaluateInput,
		content: string | undefined,
	) => { readonly integrity: IntegrityState; readonly drift?: NonNullable<ConceptSignal["drift"]> } = evaluate;
	/** True iff the latest human entry is bound by `x-okfit-integrity.verified` and its actor passes the allow-list, i.e. a digest is needed. */
	static readonly needsDigest: (input: EvaluateInput) => boolean = needsDigest;
	/**
	 * The `x-okfit-integrity.verified` binding when it names the latest human entry (same actor, same instant); `undefined` when
	 * there is no human entry, no binding, or the binding is superseded. It ignores the `[actors].humans` allow-list and
	 * whether the entry is current, which are {@link Trust.evaluate}'s questions.
	 *
	 * @public
	 */
	static readonly boundEntry: (input: Pick<EvaluateInput, "verified" | "binding">) => EvaluateInput["binding"] =
		boundEntry;
	/**
	 * `verified-drift` as a check: one document, judged by `x-okfit-integrity.verified` and the `[actors].humans` allow-list alone, hashing
	 * only when a human entry is bound by an allowed actor. Memoized and document-scope, so a keystroke reruns it for the edited
	 * document and a change to another key of the config reruns nothing. It reads no clock: the decision never depended on one.
	 * The runner gives each finding its configured severity and drops an `off` one.
	 *
	 * @internal
	 */
	static readonly check = Check.make({
		id: "verified-drift",
		codes: ["verified-drift"],
		source: "profile",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { document: Facts.Document, actors: Facts.Actors },
		run: ({ values: { document, actors } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined || exempt(concept)) return [];
				const { drift } = yield* integrityOf(inputWith(concept, actors?.humans ?? []), concept);
				const found = driftFinding(concept, drift, "warning");
				return found === undefined ? [] : [found];
			}),
	});
	/**
	 * Whether the concept is a draft, deprecated or of an unknown status. `okfit verify` refuses such a concept (or does not
	 * choose it by itself), so no finding asks for a verification of it.
	 */
	static readonly exempt: (concept: LoadedConcept) => boolean = exempt;
	/**
	 * The human verification of `concept` that still covers its content under the `[actors].humans` allow-list, or `undefined`:
	 * none, drifted, or an {@link Trust.exempt} concept.
	 */
	static readonly standing: (
		concept: LoadedConcept,
		humans: ReadonlyArray<string>,
	) => Effect.Effect<EvaluateInput["binding"], never, Digest.Digest> = standing;
	/** The {@link EvaluateInput} of a loaded concept. */
	static readonly inputOf: (concept: LoadedConcept, config: OkfitConfig) => EvaluateInput = inputOf;
	/** The {@link EvaluateInput} of a loaded concept under an `[actors].humans` allow-list, the one thing of the config the decision reads. */
	static readonly inputWith: (concept: LoadedConcept, humans: ReadonlyArray<string>) => EvaluateInput = inputWith;
	/**
	 * The one effectful step of a signal: the content digest a bound verification is checked against, or why it cannot be had.
	 * {@link Trust.needsDigest} says whether a concept needs it.
	 */
	static readonly contentDigest: (concept: LoadedConcept) => Effect.Effect<ContentDigest, never, Digest.Digest> =
		contentDigest;
	/**
	 * The signal of a concept without the clock: its tier and its integrity decision, a pure function of the concept, the
	 * `[actors].humans` allow-list and the content digest ({@link Trust.contentDigest}, needed only when
	 * {@link Trust.needsDigest} says so). {@link Trust.withClock} finishes it into a {@link ConceptSignal}.
	 *
	 * Throws an `Error` (a defect, not a typed failure) when `content` is `undefined` for a concept whose
	 * {@link Trust.needsDigest} holds: the decision cannot be made without the digest, so ask {@link Trust.needsDigest}
	 * first and pass {@link Trust.contentDigest}'s answer when it is true.
	 */
	static readonly parts: (
		concept: LoadedConcept,
		humans: ReadonlyArray<string>,
		content: ContentDigest | undefined,
	) => SignalParts = partsOf;
	/** The {@link ConceptSignal} of a concept from its {@link SignalParts}: the staleness at `now` is the only thing added. */
	static readonly withClock: (concept: LoadedConcept, parts: SignalParts, now: DateTime.Utc) => ConceptSignal =
		withClock;
}
