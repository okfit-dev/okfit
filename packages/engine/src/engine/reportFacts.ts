import type { LoadedBundle, LoadedConcept } from "@okfit/core";
import type { ConceptSignal, ContentDigest, ProfileDiagnostic, SignalParts } from "@okfit/profiles";
import { Trust } from "@okfit/profiles";
import type { DateTime } from "effect";
import { Effect, Option, Result } from "effect";
import type { Digest } from "effect/crypto";
import type { Change, Fact, FactGraph, Recomputed, Source, SourceFamily } from "../facts/FactGraph.js";
import { set } from "../facts/FactGraph.js";
import { inRoot, memberKey, rootOfKey } from "../facts/keys.js";
import type { MigrationFinding } from "../migrate/findings.js";
import { hasLegacyKeyNames, keyRenamesFor } from "../sync/legacyKeys.js";
import type { Documents } from "./documents.js";
import type { BundleInputs } from "./events.js";

/**
 * What a step's `RunResult` carries besides the conformance and lint findings, as nodes of the fact graph.
 *
 * `profileDiagnostics` and `legacyKeys` are facts over the bundle fact (and the bundle's inputs), so they recompute when
 * the bundle does and keep their revision when the list comes out the same. A migration report reads the Markdown that is
 * not a concept, and a fact's compute is synchronous and pure, so `migration` is a source the step stores, whole, with a
 * structural equality: a step that finds the same findings leaves its revision where it was.
 *
 * A trust signal is a fact per concept (`signal[root\0file]`), over that concept's parse and the `[actors].humans`
 * allow-list, so an edit recomputes the edited concept's signal alone. The one effect in it is the content digest a bound
 * verification is checked against (`Digest` is an effect), so the fact reads a source the step keeps beside it
 * (`signalInput[root\0file]`): the concept as the step saw it, and its digest when one is needed. The step commits a
 * member only for a concept whose parse is not the one it holds, hashing outside the graph only then and only for a
 * bound verification, so a signal never recomputes with a digest of another parse. The clock is the other thing a signal
 * reads (staleness), and a fact reads none, so the bundle's `signals` are assembled from the members and the staleness
 * at the step's `now`, and stored whole with a structural equality.
 *
 * @internal
 */
export interface ReportFacts {
	/** `Profile.check` over the bundle (R5: not a check, because a profile's codes are not core's); `[]` without a profile. */
	readonly profileDiagnostics: (root: string) => Fact<ReadonlyArray<ProfileDiagnostic>>;
	/** The sorted ids of the concepts that still carry okfit's old key names; `[]` for a root with no inputs. */
	readonly legacyKeys: (root: string) => Fact<ReadonlyArray<string>>;
	/** The trust signal of every concept of the root, keyed by concept id; one member per root, assembled by {@link ReportFacts.trust}. */
	readonly signals: SourceFamily<ReadonlyMap<string, ConceptSignal>>;
	/**
	 * The trust signal of every concept of `bundle` (the root's documents, brought up to date) at `now`, assembled from the
	 * concepts' own signal facts. It hashes a concept only when a human entry is bound by an allowed actor and the concept's
	 * parse changed since it was last hashed, commits that digest (what the commit recomputed goes to `recomputed`), and
	 * releases the members of concepts the bundle no longer has.
	 */
	readonly trust: (request: TrustRequest) => Effect.Effect<ReadonlyMap<string, ConceptSignal>, never, Digest.Digest>;
	/** What reads differently under a target OKF version; one member per root and target, keyed {@link migrationKey}. */
	readonly migration: SourceFamily<ReadonlyArray<MigrationFinding>>;
	/** Drops the root's members of every family. Call it after the facts that read them are gone. */
	readonly release: (root: string) => void;
}

/**
 * What {@link ReportFacts.trust} needs.
 *
 * @internal
 */
export interface TrustRequest {
	readonly root: string;
	readonly bundle: LoadedBundle;
	readonly now: DateTime.Utc;
	/** Where what the digest commit recomputed is appended. */
	readonly recomputed: Array<Recomputed>;
}

/** What `signalInput[root\0file]` holds: one parse of a concept, and its content digest once it has been hashed. */
interface SignalInput {
	/** The concept (the very parse) the step last saw; `undefined` before the first. */
	readonly concept: LoadedConcept | undefined;
	/** The digest of `concept`, when a bound verification needed one; a digest is of one parse and never changes for it. */
	readonly digest: ContentDigest | undefined;
}

const NO_INPUT: SignalInput = { concept: undefined, digest: undefined };

/** The parse and the very digest settle whether a hold moved. */
const sameInput = (a: SignalInput, b: SignalInput): boolean => a.concept === b.concept && a.digest === b.digest;

/** The key of one root's migration report under one target: apart by a character no path or version holds. */
export const migrationKey = memberKey;

/** A fact's value; a compute that threw is a bug in the engine, not a result. @internal */
export const factValue = <A>(facts: FactGraph, fact: Fact<A>): A => {
	const read = facts.get(fact);
	if (Result.isFailure(read)) throw read.failure;
	return read.success;
};

const sameJson = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

const sameList = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>): boolean =>
	a.length === b.length && a.every((value, at) => sameJson(value, b[at]));

const sameSignals = (a: ReadonlyMap<string, ConceptSignal>, b: ReadonlyMap<string, ConceptSignal>): boolean =>
	a.size === b.size && [...a].every(([id, signal]) => b.has(id) && sameJson(signal, b.get(id)));

/**
 * The concept a signal is computed over: the parse the documents fact holds when it describes the very bytes of the
 * bundle's concept, else the bundle's own. The parse keeps its identity while its file is unchanged (`Bundle.assemble`
 * makes every concept anew when the bundle reads the current computation), which is what lets an edit recompute one
 * signal; but a signal is a statement about the bundle's concept, so a parse that is not that concept's document and
 * frontmatter is never taken: slower, never wrong.
 *
 * @internal
 */
export const ownParse = (parsed: LoadedConcept | undefined, assembled: LoadedConcept): LoadedConcept =>
	parsed !== undefined && parsed.document === assembled.document && parsed.frontmatter === assembled.frontmatter
		? parsed
		: assembled;

const NO_SIGNALS: ReadonlyMap<string, ConceptSignal> = new Map();
const NO_HUMANS: ReadonlyArray<string> = [];

/**
 * Builds the report facts over one fact graph. `inputsOf` names the source that holds a bundle's inputs.
 *
 * @internal
 */
export const makeReportFacts = (
	facts: FactGraph,
	documents: Documents,
	inputsOf: (root: string) => Source<Option.Option<BundleInputs>>,
): ReportFacts => {
	const profileDiagnostics = facts.family<ReadonlyArray<ProfileDiagnostic>>(
		"profileDiagnostics",
		(root) => (read) => {
			const inputs = read(inputsOf(root));
			const profile = Option.isSome(inputs) ? inputs.value.profile : Option.none();
			return Option.isNone(profile) ? [] : profile.value.check(read(documents.bundle(root)));
		},
		{ equals: sameList },
	);
	const legacyKeys = facts.family<ReadonlyArray<string>>(
		"legacyKeys",
		(root) => (read) => {
			const inputs = read(inputsOf(root));
			if (Option.isNone(inputs)) return [];
			const renames = keyRenamesFor(inputs.value.config);
			return [...read(documents.bundle(root)).concepts]
				.filter(([, concept]) => hasLegacyKeyNames(concept, renames))
				.map(([id]) => id as string)
				.sort();
		},
		{ equals: sameList },
	);
	const signals = facts.sourceFamily<ReadonlyMap<string, ConceptSignal>>("signals", () => NO_SIGNALS, {
		equals: sameSignals,
	});
	// The one part of the config the integrity decision reads, so another key of `[actors]` moves no signal.
	const humans = facts.family<ReadonlyArray<string>>(
		"humans",
		(root) => (read) => {
			const inputs = read(inputsOf(root));
			return Option.isSome(inputs) ? (inputs.value.config.actors?.humans ?? []) : NO_HUMANS;
		},
		{ equals: sameList },
	);
	const signalInputs = facts.sourceFamily<SignalInput>("signalInput", () => NO_INPUT, { equals: sameInput });
	const signalParts = facts.family<SignalParts | undefined>(
		"signal",
		(key) => (read) => {
			const { concept, digest } = read(signalInputs.get(key));
			if (concept === undefined) return undefined;
			const allowed = read(humans.get(rootOfKey(key)));
			if (!Trust.needsDigest(Trust.inputWith(concept, allowed))) return Trust.parts(concept, allowed, undefined);
			// `undefined` until the step has hashed this parse (the step does so before it reads a signal).
			return digest === undefined ? undefined : Trust.parts(concept, allowed, digest);
		},
		{ equals: sameJson },
	);

	/** Releases the members of `family` that belong to `root` and are not in `keep`. */
	const releaseFrom = (
		family: { keys: () => ReadonlyArray<string>; remove: (key: string) => void },
		root: string,
		keep?: ReadonlySet<string>,
	) => {
		for (const key of family.keys()) if (inRoot(key, root) && keep?.has(key) !== true) family.remove(key);
	};

	/** One span times the whole step, as `Trust.signals` does: the signal of each concept is a fact, with no span of its own. */
	const trust: ReportFacts["trust"] = ({ root, bundle, now, recomputed }) =>
		Effect.gen(function* () {
			const allowed = factValue(facts, humans.get(root));
			const held = new Set<string>();
			const changes: Array<Change> = [];
			for (const assembled of bundle.concepts.values()) {
				const key = memberKey(root, assembled.path);
				held.add(key);
				// The parse the document fact holds, not the bundle's copy: `Bundle.assemble` makes every concept anew when the
				// bundle reads the current computation, so only the parse keeps its identity while the file is unchanged.
				const concept = ownParse(factValue(facts, documents.parsed(root, assembled.path))?.concept, assembled);
				// The member exists before the signal that reads it does: a fact cannot create one.
				const member = signalInputs.get(key);
				const had = facts.current(member);
				const needed = Trust.needsDigest(Trust.inputWith(concept, allowed));
				if (had.concept === concept && (!needed || had.digest !== undefined)) continue;
				const digest = needed ? yield* Trust.contentDigest(concept) : undefined;
				changes.push(set(member, { concept, digest }));
			}
			if (changes.length > 0) recomputed.push(...facts.commit(changes).recomputed);
			// A concept the bundle no longer has: its signal first, then the input it read.
			releaseFrom(signalParts, root, held);
			releaseFrom(signalInputs, root, held);
			const out = new Map<string, ConceptSignal>();
			for (const [id, concept] of bundle.concepts) {
				const parts = factValue(facts, signalParts.get(memberKey(root, concept.path)));
				if (parts === undefined) {
					throw new Error(`the trust signal of ${concept.path} was read before its digest was hashed`);
				}
				out.set(id, Trust.withClock(concept, parts, now));
			}
			return out;
		}).pipe(Effect.withSpan("Trust.signals"));

	const migration = facts.sourceFamily<ReadonlyArray<MigrationFinding>>("migration", () => [], { equals: sameList });
	return {
		profileDiagnostics: (root) => profileDiagnostics.get(root),
		legacyKeys: (root) => legacyKeys.get(root),
		signals,
		trust,
		migration,
		release: (root) => {
			profileDiagnostics.remove(root);
			legacyKeys.remove(root);
			signals.remove(root);
			// The signals before the inputs and the humans they read.
			releaseFrom(signalParts, root);
			releaseFrom(signalInputs, root);
			humans.remove(root);
			releaseFrom(migration, root);
		},
	};
};
