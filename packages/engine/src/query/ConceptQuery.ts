import type { DerivedStatus, GraphNodeKind, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { ConceptId, Derive, Graph } from "@okfit/core";
import { Effect, Option } from "effect";
import { changedConceptIds } from "../changedDuringLoad.js";
import type { CitedSignal } from "../cited/signal.js";
import { citedFor } from "../cited/signal.js";
import { QueryConceptNotFoundError, QueryUnknownVocabularyError } from "../errors.js";
import type { ConceptRef, SetGraphResult } from "../graph/runSet.js";
import type { ConceptSignal } from "../provenance/Trust.js";

/**
 * Filter for {@link ConceptQuery.list}. Every field is optional; an absent
 * field does not constrain.
 *
 * @public
 */
export interface ConceptFilter {
	/** OR across types. */
	readonly types?: ReadonlyArray<string>;
	/** AND: every tag must be present. */
	readonly tags?: ReadonlyArray<string>;
	/** OR, compared against `Derive.status` (an absent status reads as stable; a status outside the vocabulary is `unknown`). */
	readonly statuses?: ReadonlyArray<DerivedStatus>;
	/** `"current"`: integrity current; `"unverified"`: tier unverified. */
	readonly verified?: "current" | "unverified";
	/** `true`: integrity drifted. */
	readonly drifted?: boolean;
	/** `true`: a file the concept cites changed since a human verified it. Needs the cited signals. */
	readonly codeChanged?: boolean;
	/** `true`: `stale_after` has passed. */
	readonly stale?: boolean;
	/**
	 * `true`: current knowledge only (OKF 0.3 section 5.4). Keeps concepts whose derived status is `draft` or
	 * `stable`; a `deprecated` or `unknown` concept is dropped. The replacement a deprecated concept points to
	 * (`Graph.replacement`) is always draft or stable, so it is listed once, in id order, when it passes the other
	 * filters; a replacement that fails one (a `types` filter, say) is not listed. An explicit `statuses` filter
	 * still constrains the result and `current` never widens it, so `{ current: true, statuses: ["deprecated"] }`
	 * lists nothing: a deprecated concept is not current knowledge.
	 */
	readonly current?: boolean;
}

/** One outgoing link of a concept. @public */
export interface ConceptLink {
	readonly to: string;
	readonly kind: GraphNodeKind;
	readonly source: "body" | "frontmatter";
	readonly field?: string;
}

/** One graph neighbour; `concept` is `null` for a non-concept node (J-4). @public */
export interface ConceptNeighbor {
	readonly id: string;
	readonly kind: GraphNodeKind;
	readonly concept: LoadedConcept | null;
}

/** A concept of a set with the bundle it is in. @public */
export interface BundleConcept {
	readonly bundle: string;
	readonly concept: LoadedConcept;
}

/** A graph neighbour in a set: {@link ConceptNeighbor} with the bundle its node is in. @public */
export interface SetConceptNeighbor extends ConceptNeighbor {
	readonly bundle: string;
}

/** One bundle's input to {@link ConceptQuery.listInSet}: what `list` takes for a single bundle, with the bundle's name. @public */
export interface SetConceptMember {
	readonly name: string;
	readonly bundle: LoadedBundle;
	readonly config: OkfitConfig;
	readonly signals: ReadonlyMap<string, ConceptSignal>;
	/** `citedSignals`' answer, which the `codeChanged` filter reads. */
	readonly cited?: ReadonlyMap<string, CitedSignal>;
}

/** The neighbours of one concept of a set. @public */
export interface SetNeighbors {
	readonly ref: ConceptRef;
	readonly outgoing: ReadonlyArray<SetConceptNeighbor>;
	readonly incoming: ReadonlyArray<SetConceptNeighbor>;
}

const byId = (a: LoadedConcept, b: LoadedConcept): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const resolve = (
	bundle: LoadedBundle,
	rawId: string,
): Effect.Effect<{ readonly id: ConceptId; readonly concept: LoadedConcept }, QueryConceptNotFoundError> =>
	Effect.gen(function* () {
		const normalized = ConceptId.normalize(rawId);
		if (Option.isNone(normalized)) {
			return yield* Effect.fail(new QueryConceptNotFoundError({ id: rawId, reason: "empty-id" }));
		}
		const id = normalized.value;
		const concept = bundle.concepts.get(id);
		if (concept === undefined) {
			// A concept the load dropped as `read-changed` is not absent: it changed under the read (transient).
			return yield* Effect.fail(
				changedConceptIds(bundle).includes(id)
					? new QueryConceptNotFoundError({ id, reason: "changed-during-read" })
					: new QueryConceptNotFoundError({ id: rawId, reason: "not-a-concept" }),
			);
		}
		return { id, concept };
	});

/**
 * Read-only queries over a loaded bundle, shared by `okfit query` and the MCP
 * tools.
 *
 * @public
 */
export const ConceptQuery = {
	/**
	 * Validates types then tags against config (first unknown fails), then filters
	 * and sorts by id. `signals` is `Trust.signals(bundle, config, now)`; a concept with
	 * no signal is a caller defect.
	 */
	list: (
		bundle: LoadedBundle,
		config: OkfitConfig,
		filter: ConceptFilter,
		signals: ReadonlyMap<string, ConceptSignal>,
		cited?: ReadonlyMap<string, CitedSignal>,
	): Effect.Effect<ReadonlyArray<LoadedConcept>, QueryUnknownVocabularyError> =>
		Effect.gen(function* () {
			const declaredTypes = Object.keys(config.types ?? {}).toSorted();
			const declaredTags = Object.keys(config.tags ?? {}).toSorted();
			const types = filter.types ?? [];
			for (const type of types) {
				if (!declaredTypes.includes(type)) {
					return yield* Effect.fail(
						new QueryUnknownVocabularyError({ kind: "type", requested: type, valid: declaredTypes }),
					);
				}
			}
			const requestedTags = filter.tags ?? [];
			for (const tag of requestedTags) {
				if (!declaredTags.includes(tag)) {
					return yield* Effect.fail(
						new QueryUnknownVocabularyError({ kind: "tag", requested: tag, valid: declaredTags }),
					);
				}
			}
			const statuses = filter.statuses ?? [];
			const needsSignal = filter.verified !== undefined || filter.drifted !== undefined || filter.stale !== undefined;
			if (needsSignal) {
				for (const concept of bundle.concepts.values()) {
					if (!signals.has(concept.id)) {
						return yield* Effect.die(new Error(`ConceptQuery.list: no trust signal for concept "${concept.id}"`));
					}
				}
			}
			if (filter.codeChanged !== undefined && cited === undefined)
				return yield* Effect.die(new Error("ConceptQuery.list: `codeChanged` asked for with no cited signals"));
			const passesOthers = (concept: LoadedConcept): boolean => {
				if (types.length > 0 && !types.includes(concept.frontmatter.type)) return false;
				const tags = concept.frontmatter.tags ?? [];
				if (!requestedTags.every((tag) => tags.includes(tag))) return false;
				const changed = citedFor(cited, concept.id).state === "changed";
				if (filter.codeChanged !== undefined && changed !== filter.codeChanged) return false;
				const signal = signals.get(concept.id);
				if (signal !== undefined) {
					if (filter.verified === "current" && signal.integrity !== "current") return false;
					if (filter.verified === "unverified" && signal.tier !== "unverified") return false;
					if (filter.drifted !== undefined && (signal.integrity === "drifted") !== filter.drifted) return false;
					if (filter.stale !== undefined && signal.stale !== filter.stale) return false;
				}
				return true;
			};
			const passesStatus = (concept: LoadedConcept): boolean => {
				const status = Derive.status(concept.frontmatter);
				if (statuses.length > 0 && !statuses.some((wanted) => wanted === status)) return false;
				return filter.current !== true || status === "draft" || status === "stable";
			};
			// A deprecated concept's replacement is always draft or stable (`Graph.replacement`), so under `current`
			// the plain status test already lists it whenever it passes the other filters: nothing is added or deduplicated.
			const found = [...bundle.concepts.values()].filter((concept) => passesOthers(concept) && passesStatus(concept));
			// Sort by id for a stable, deterministic order: ids are unique, so this
			// needs no secondary key, and a plain compare avoids locale-sensitive
			// collation across repeated calls.
			return found.toSorted(byId);
		}),

	/** One concept by tolerant id, with its outgoing links. */
	get: (
		bundle: LoadedBundle,
		id: string,
	): Effect.Effect<
		{
			readonly concept: LoadedConcept;
			readonly links: ReadonlyArray<ConceptLink>;
			/** The current replacement of a deprecated concept (`Graph.replacement`); `null` when there is none. */
			readonly replacement: ConceptId | null;
		},
		QueryConceptNotFoundError
	> =>
		Effect.gen(function* () {
			const resolved = yield* resolve(bundle, id);
			// Read graph.edges rather than LinkGraph.successors: successors returns
			// unique target nodes only and drops the per-edge source/field this
			// result reports (J-23).
			const graph = Graph.fromBundle(bundle);
			const links = graph.edges
				.filter((edge) => edge.from === resolved.id)
				.map(
					(edge): ConceptLink => ({
						to: edge.to,
						kind: Option.match(graph.node(edge.to), { onNone: () => "missing" as const, onSome: (node) => node.kind }),
						source: edge.data.source,
						...(edge.data.field === undefined ? {} : { field: edge.data.field }),
					}),
				);
			return {
				concept: resolved.concept,
				links,
				replacement: Option.getOrNull(Graph.replacement(bundle, resolved.id)),
			};
		}),

	/** Outgoing and incoming graph neighbours of one concept. */
	neighbors: (
		bundle: LoadedBundle,
		id: string,
	): Effect.Effect<
		{
			readonly id: string;
			readonly outgoing: ReadonlyArray<ConceptNeighbor>;
			readonly incoming: ReadonlyArray<ConceptNeighbor>;
		},
		QueryConceptNotFoundError
	> =>
		Effect.gen(function* () {
			const resolved = yield* resolve(bundle, id);
			// Here successors/predecessors are correct, unlike in get: this reports
			// unique neighbours only and needs no per-edge data (J-23). The concept
			// lookup above is repeated on purpose even though successors/
			// predecessors return [] for an unknown id: an unknown id is a caller
			// mistake, and an empty result would hide it.
			const graph = Graph.fromBundle(bundle);
			const project = (node: { readonly id: string; readonly kind: GraphNodeKind }): ConceptNeighbor => {
				if (node.kind !== "concept") return { id: node.id, kind: node.kind, concept: null };
				// A "concept"-kind node is by construction present in bundle.concepts;
				// emit null rather than throw if that invariant is ever violated (J-4).
				return { id: node.id, kind: node.kind, concept: bundle.concepts.get(node.id as ConceptId) ?? null };
			};
			return {
				id: resolved.id,
				outgoing: graph.successors(resolved.id).map(project),
				incoming: graph.predecessors(resolved.id).map(project),
			};
		}),
	/**
	 * {@link ConceptQuery.list} over several bundles: each concept comes with its bundle, bundles in the order given and
	 * concepts by id within one. A type or tag is accepted when any of the members declares it; the first one that none
	 * declares fails (types before tags), with the names all the members declare as `valid`. A bundle is then filtered
	 * by its own vocabulary: by the requested types it declares, and it contributes nothing when it declares none of
	 * them or lacks a requested tag. No members is an empty list, whatever the filter.
	 */
	listInSet: (
		members: ReadonlyArray<SetConceptMember>,
		filter: ConceptFilter,
	): Effect.Effect<ReadonlyArray<BundleConcept>, QueryUnknownVocabularyError> =>
		Effect.gen(function* () {
			if (members.length === 0) return [];
			const types = filter.types ?? [];
			const tags = filter.tags ?? [];
			const declaredTypes = new Set(members.flatMap(({ config }) => Object.keys(config.types ?? {})));
			const declaredTags = new Set(members.flatMap(({ config }) => Object.keys(config.tags ?? {})));
			const type = types.find((name) => !declaredTypes.has(name));
			if (type !== undefined) {
				return yield* Effect.fail(
					new QueryUnknownVocabularyError({ kind: "type", requested: type, valid: [...declaredTypes].toSorted() }),
				);
			}
			const tag = tags.find((name) => !declaredTags.has(name));
			if (tag !== undefined) {
				return yield* Effect.fail(
					new QueryUnknownVocabularyError({ kind: "tag", requested: tag, valid: [...declaredTags].toSorted() }),
				);
			}
			const found: Array<BundleConcept> = [];
			for (const member of members) {
				const ownTypes = types.filter((name) => Object.hasOwn(member.config.types ?? {}, name));
				// `list` reads an empty `types` as no filter, so a member that declares none of them is skipped here.
				if (types.length > 0 && ownTypes.length === 0) continue;
				if (!tags.every((name) => Object.hasOwn(member.config.tags ?? {}, name))) continue;
				const narrowed = { ...filter, types: ownTypes };
				const listed = yield* ConceptQuery.list(member.bundle, member.config, narrowed, member.signals, member.cited);
				for (const concept of listed) found.push({ bundle: member.name, concept });
			}
			return found;
		}),

	/**
	 * {@link ConceptQuery.neighbors} over a set graph: the concept's neighbours in its own bundle, then those across
	 * bundles (`reference` and `sibling` edges), each with the bundle its node is in. A neighbour in a bundle that was loaded but
	 * not selected carries its concept too (`null` still means a node that is not a concept), and an incoming edge from an unselected bundle is not seen: `cross` holds only edges
	 * whose source is selected. A bundle that is not in the result, or an id that names no concept of it, fails as `neighbors` does.
	 */
	neighborsInSet: (result: SetGraphResult, ref: ConceptRef): Effect.Effect<SetNeighbors, QueryConceptNotFoundError> =>
		Effect.gen(function* () {
			const home = result.loaded.find((member) => member.entry.name === ref.bundle);
			if (home === undefined) {
				return yield* Effect.fail(new QueryConceptNotFoundError({ id: ref.id, reason: "not-a-concept" }));
			}
			const own = yield* ConceptQuery.neighbors(home.bundle, ref.id);
			const here = (neighbor: ConceptNeighbor): SetConceptNeighbor => ({ ...neighbor, bundle: ref.bundle });
			const across = (other: ConceptRef): SetConceptNeighbor => ({
				id: other.id,
				bundle: other.bundle,
				kind: "concept",
				concept: result.present.get(other.bundle)?.concepts.get(other.id as ConceptId) ?? null,
			});
			const unique = (neighbors: ReadonlyArray<SetConceptNeighbor>): ReadonlyArray<SetConceptNeighbor> => {
				const seen = new Set<string>();
				return neighbors.filter((n) => {
					const key = JSON.stringify([n.bundle, n.id]);
					if (seen.has(key)) return false;
					seen.add(key);
					return true;
				});
			};
			const is = (a: ConceptRef) => a.bundle === ref.bundle && a.id === own.id;
			return {
				ref: { bundle: ref.bundle, id: own.id },
				outgoing: unique([
					...own.outgoing.map(here),
					...result.graph.cross.filter((edge) => is(edge.from)).map((edge) => across(edge.to)),
				]),
				incoming: unique([
					...own.incoming.map(here),
					...result.graph.cross.filter((edge) => is(edge.to)).map((edge) => across(edge.from)),
				]),
			};
		}),
} as const;
