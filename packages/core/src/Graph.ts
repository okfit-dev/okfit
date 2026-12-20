import { Graph as EffectGraph, Option, Schema } from "effect";
import type { LoadedBundle, LoadedConcept } from "./Bundle.js";
import type { ConceptId } from "./ConceptId.js";
import { Derive } from "./Derive.js";
import { DiagnosticRange } from "./Diagnostic.js";
import type { BundleIndex, LinkResolution as InternalLinkResolution } from "./internal/links.js";
import { frontmatterFieldSpan, pathFieldsOf, resolvePathField, resolveTarget } from "./internal/links.js";
import { OkfVersion } from "./OkfVersion.js";

/**
 * Kind of a graph node: a loaded concept, an existing non-concept file (including reserved
 * `index.md`/`log.md`), or a placeholder for a target that does not exist (D-25).
 *
 * @public
 */
export const GraphNodeKind = Schema.Literals(["concept", "file", "missing"]);

/** @public */
export type GraphNodeKind = typeof GraphNodeKind.Type;

/** Frontmatter fields whose value is a bundle path (D-23). @public */
export type PathField =
	| "resource"
	| "sources.resource"
	| "computation"
	| "executor.resource"
	| "attester.resource"
	| "superseded_by";

/**
 * How one reference resolved (D-23, D-24); `via` says which D-23 branch produced a node: `rooted` (a leading
 * `/`), `file` (against the linking file's directory) or `root` (a bare path against the bundle root).
 *
 * @public
 */
export type LinkResolution =
	| { readonly _tag: "url" }
	| { readonly _tag: "self" }
	| { readonly _tag: "external" }
	| { readonly _tag: "descriptor" }
	| {
			readonly _tag: "node";
			readonly id: string;
			readonly kind: GraphNodeKind;
			readonly via: "rooted" | "file" | "root";
	  };

// Compile-time check that the public type and the internal implementation type stay identical.
const _sameResolution = (value: InternalLinkResolution): LinkResolution => value;
const _sameResolutionBack = (value: LinkResolution): InternalLinkResolution => value;
void _sameResolution;
void _sameResolutionBack;

/** A node: a concept id, or a bundle-relative path with extension for `file` and `missing` nodes. @public */
export interface GraphNode {
	readonly id: string;
	readonly kind: GraphNodeKind;
}

/** Edge data (D-25): where the link was written, its raw text, and its span in the linking file when locatable. @public */
export interface GraphEdge {
	readonly source: "body" | "frontmatter";
	readonly field?: PathField;
	readonly raw: string;
	readonly position?: DiagnosticRange;
}

/** An edge with its endpoints as node ids. @public */
export interface GraphLink {
	readonly from: string;
	readonly to: string;
	readonly data: GraphEdge;
}

/**
 * One document's edge: a {@link GraphLink} plus the kind of its target node, so a consumer can tell a dangling
 * link (`kind: "missing"`) without the whole graph.
 *
 * @public
 */
export interface DocumentLink extends GraphLink {
	/** The kind of the node `to` names. */
	readonly kind: GraphNodeKind;
}

/**
 * What a document's links resolve against: the bundle's files and concept ids, the version-gated root fallback,
 * and each concept's heading slugs (by concept id). Two values are {@link (LinkTargets:variable).equals} when no link in
 * any document could resolve or anchor differently, whatever else in the bundle changed.
 *
 * @public
 */
export interface LinkTargets {
	/** Every walked file, posix and bundle-relative with its extension. */
	readonly files: ReadonlySet<string>;
	/** Every loaded concept id. */
	readonly concepts: ReadonlySet<string>;
	/** Whether a bare value may fall back to the bundle root (OKF 0.2 or undeclared). */
	readonly rootFallback: boolean;
	/** Heading slugs of each concept's document, keyed by concept id. */
	readonly slugs: ReadonlyMap<string, ReadonlyArray<string>>;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
	if (a.size !== b.size) return false;
	for (const value of a) if (!b.has(value)) return false;
	return true;
};

const sameSlugs = (a: ReadonlyArray<string>, b: ReadonlyArray<string> | undefined): boolean =>
	b !== undefined && a.length === b.length && a.every((slug, at) => slug === b[at]);

/** @public */
export const LinkTargets = {
	/**
	 * Pure. Whether `a` and `b` resolve and anchor every link the same way: equal `files` and `concepts`, equal
	 * `rootFallback`, and the same heading slugs, in order, for every concept id. Nothing else about a document's
	 * text takes part, so a prose edit leaves two values equal.
	 */
	equals: (a: LinkTargets, b: LinkTargets): boolean =>
		a.rootFallback === b.rootFallback &&
		sameSet(a.files, b.files) &&
		sameSet(a.concepts, b.concepts) &&
		a.slugs.size === b.slugs.size &&
		[...a.slugs].every(([id, slugs]) => sameSlugs(slugs, b.slugs.get(id))),
};

interface PendingEdge {
	readonly to: string;
	readonly kind: GraphNodeKind;
	readonly data: GraphEdge;
}

const edgesOf = (concept: LoadedConcept, lookup: BundleIndex): ReadonlyArray<PendingEdge> => {
	const out: Array<PendingEdge> = [];
	const { document } = concept;
	for (const ref of pathFieldsOf(concept.frontmatter)) {
		const resolved = resolvePathField(concept.path, ref.field, ref.raw, lookup);
		if (resolved._tag !== "node") continue;
		const span = frontmatterFieldSpan(concept.document, ref);
		const position =
			span === undefined ? {} : { position: DiagnosticRange.fromDocument(document, span.offset, span.length) };
		out.push({
			to: resolved.id,
			kind: resolved.kind,
			data: { source: "frontmatter", field: ref.field, raw: ref.raw, ...position },
		});
	}
	for (const link of concept.document.links) {
		if (link.url === undefined || link.node.type === "linkReference" || link.node.type === "imageReference") continue;
		const resolved = resolveTarget(concept.path, link.url, lookup);
		if (resolved._tag !== "node") continue;
		const { start, end } = link.node.position;
		const position = DiagnosticRange.fromDocument(document, start.offset, end.offset - start.offset);
		out.push({ to: resolved.id, kind: resolved.kind, data: { source: "body", raw: link.url, position } });
	}
	return out;
};

const defaultLabels = { nodeLabel: (node: GraphNode) => node.id, edgeLabel: (edge: GraphEdge) => edge.field ?? "" };

/**
 * The link graph of a bundle over `effect/Graph` (D-26). `graph` is the underlying directed graph for
 * `dfs`, `topo`, `stronglyConnectedComponents`; `index` maps node ids to `NodeIndex`.
 *
 * @public
 */
export class LinkGraph {
	readonly graph: EffectGraph.DirectedGraph<GraphNode, GraphEdge>;
	readonly index: ReadonlyMap<string, EffectGraph.NodeIndex>;
	readonly nodes: ReadonlyArray<GraphNode>;
	readonly edges: ReadonlyArray<GraphLink>;

	private constructor(
		graph: EffectGraph.DirectedGraph<GraphNode, GraphEdge>,
		index: ReadonlyMap<string, EffectGraph.NodeIndex>,
	) {
		this.graph = graph;
		this.index = index;
		const byIndex = new Map(EffectGraph.entries(EffectGraph.nodes(graph)));
		this.nodes = [...byIndex.values()];
		this.edges = Array.from(EffectGraph.values(EffectGraph.edges(graph)), (edge) => ({
			from: byIndex.get(edge.source)?.id ?? "",
			to: byIndex.get(edge.target)?.id ?? "",
			data: edge.data,
		}));
	}

	/** @internal */
	static readonly _make = (
		graph: EffectGraph.DirectedGraph<GraphNode, GraphEdge>,
		index: ReadonlyMap<string, EffectGraph.NodeIndex>,
	): LinkGraph => new LinkGraph(graph, index);

	/** The node with `id`, if present. */
	node(id: string): Option.Option<GraphNode> {
		const at = this.index.get(id);
		return at === undefined ? Option.none() : EffectGraph.getNode(this.graph, at);
	}

	/** Unique targets of outgoing edges; `[]` for an unknown id. */
	successors(id: string): ReadonlyArray<GraphNode> {
		return this.neighbours(id, (graph, at) => EffectGraph.successors(graph, at));
	}

	/** Unique sources of incoming edges; `[]` for an unknown id. */
	predecessors(id: string): ReadonlyArray<GraphNode> {
		return this.neighbours(id, (graph, at) => EffectGraph.predecessors(graph, at));
	}

	/** Edges whose target is a `missing` node; the input of lint `broken-links`. */
	dangling(): ReadonlyArray<GraphLink> {
		return this.edges.filter((link) => Option.exists(this.node(link.to), (node) => node.kind === "missing"));
	}

	/** Mermaid flowchart; nodes labelled by id, frontmatter edges by field. */
	toMermaid(options?: EffectGraph.MermaidOptions<GraphNode, GraphEdge>): string {
		return EffectGraph.toMermaid(this.graph, { ...defaultLabels, ...options });
	}

	/** GraphViz DOT; same labelling defaults as `toMermaid`. */
	toGraphViz(options?: EffectGraph.GraphVizOptions<GraphNode, GraphEdge>): string {
		return EffectGraph.toGraphViz(this.graph, { ...defaultLabels, ...options });
	}

	private neighbours(
		id: string,
		pick: (
			graph: EffectGraph.DirectedGraph<GraphNode, GraphEdge>,
			at: EffectGraph.NodeIndex,
		) => Array<EffectGraph.NodeIndex>,
	): ReadonlyArray<GraphNode> {
		const at = this.index.get(id);
		if (at === undefined) return [];
		return [...new Set(pick(this.graph, at))].flatMap((next) => Option.toArray(EffectGraph.getNode(this.graph, next)));
	}
}

const indexes = new WeakMap<LoadedBundle, BundleIndex>();

/** Builds the lookup sets and the version-gated root fallback for one loaded bundle: the single place the gate is computed. */
const buildIndex = (bundle: LoadedBundle): BundleIndex => ({
	files: new Set(bundle.files),
	concepts: new Set<string>(bundle.concepts.keys()),
	rootFallback: OkfVersion.legacyFallbacks(bundle),
});

/** The lookup sets for one loaded bundle, built once: a bundle is immutable after load. */
const indexOf = (bundle: LoadedBundle): BundleIndex => {
	const cached = indexes.get(bundle);
	if (cached !== undefined) return cached;
	const built = buildIndex(bundle);
	indexes.set(bundle, built);
	return built;
};

/**
 * Which root-fallback rule {@link Graph.resolve} applies: `"declared"` follows the bundle's own `okf_version`,
 * `"legacy"` forces the OKF 0.2 root fallback on and `"current"` forces it off, whatever the bundle declares.
 *
 * @public
 */
export type FallbackRule = "declared" | "legacy" | "current";

/**
 * Static facade building a {@link LinkGraph} from a loaded bundle (D-6).
 *
 * @public
 */
export class Graph {
	private constructor() {}

	/**
	 * Pure. Resolve `raw`, written in the file at bundle-relative `from`, the way the graph does; `field`
	 * applies the path-field rules (a `sources.resource` descriptor). `rule` (default `"declared"`) states which
	 * root-fallback rule applies; it is applied per call and never cached.
	 */
	static readonly resolve = (
		bundle: LoadedBundle,
		from: string,
		raw: string,
		field?: PathField,
		rule: FallbackRule = "declared",
	): LinkResolution => {
		const declared = indexOf(bundle);
		const lookup = rule === "declared" ? declared : { ...declared, rootFallback: rule === "legacy" };
		return field === undefined ? resolveTarget(from, raw, lookup) : resolvePathField(from, field, raw, lookup);
	};

	/**
	 * Pure. {@link Graph.resolve} over the bundle's {@link (LinkTargets:interface)} instead of the loaded bundle: resolve `raw`,
	 * written in the file at bundle-relative `from`, against what every document's links resolve against (the walked
	 * files, the concept ids and the version-gated root fallback `targets` carries). It answers what `resolve` answers
	 * for the bundle the targets were taken from with the `"declared"` rule, so a check that reads only the link
	 * targets resolves as the bundle-wide rule does. `field` applies the path-field rules.
	 */
	static readonly resolveIn = (targets: LinkTargets, from: string, raw: string, field?: PathField): LinkResolution =>
		field === undefined ? resolveTarget(from, raw, targets) : resolvePathField(from, field, raw, targets);

	/**
	 * Pure. How a deprecated concept's `superseded_by` resolves in `targets` (the `"declared"` rule, as
	 * {@link Graph.resolveIn}): `undefined` for a concept that is not deprecated or sets none, so a value nobody reads is
	 * never resolved. The one resolution `superseded-by-unresolved` judges. `targets` is asked only when there is a value to
	 * resolve, so a caller that reads the targets through a fact depends on them for that concept alone.
	 */
	static readonly supersededBy = (concept: LoadedConcept, targets: () => LinkTargets): LinkResolution | undefined => {
		const raw = concept.frontmatter.superseded_by;
		return raw === undefined || Derive.status(concept.frontmatter) !== "deprecated"
			? undefined
			: resolvePathField(concept.path, "superseded_by", raw, targets());
	};

	/**
	 * Pure. The concept that replaces a deprecated concept (OKF 0.3 section 5.4): follow `superseded_by` from `id`
	 * through deprecated concepts to the first concept whose derived status is neither `deprecated` nor `unknown`
	 * (a `draft` or `stable` concept is current knowledge). `None` when `id` is not a deprecated concept, a link
	 * resolves to a non-concept or a missing target, a deprecated concept has no `superseded_by`, the chain ends at
	 * an `unknown`-status concept, or the chain revisits a concept (a cycle or a self-reference). Resolution is the
	 * one {@link Graph.resolve} performs, so a bare value in a v0.2 bundle resolves through the root fallback.
	 *
	 * @public
	 */
	static readonly replacement = (bundle: LoadedBundle, id: ConceptId): Option.Option<ConceptId> => {
		const visited = new Set<string>();
		let current = bundle.concepts.get(id);
		while (current !== undefined) {
			const status = Derive.status(current.frontmatter);
			if (status !== "deprecated") {
				// The start is not deprecated (nothing to replace), or the chain reached its end.
				return visited.size === 0 || status === "unknown" ? Option.none() : Option.some(current.id);
			}
			if (visited.has(current.id)) return Option.none();
			visited.add(current.id);
			const raw = current.frontmatter.superseded_by;
			if (raw === undefined) return Option.none();
			const resolved = Graph.resolve(bundle, current.path, raw, "superseded_by");
			if (resolved._tag !== "node" || resolved.kind !== "concept") return Option.none();
			const next = bundle.concepts.get(resolved.id as ConceptId);
			if (next === undefined || visited.has(next.id)) return Option.none();
			current = next;
		}
		return Option.none();
	};

	/**
	 * Pure. The lookup values every document of `bundle` resolves its links against, with each concept's heading
	 * slugs; compare two with {@link (LinkTargets:variable).equals}.
	 */
	static readonly linkTargets = (bundle: LoadedBundle): LinkTargets => ({
		...indexOf(bundle),
		slugs: new Map([...bundle.concepts].map(([id, concept]) => [id, concept.document.headingSlugs])),
	});

	/**
	 * Pure. The edges {@link Graph.fromBundle} holds whose `from` is `concept`, in the same order and with the same
	 * data, each with the kind of its target node. A link that resolves to no node (a URL, a self link, an external
	 * path, a descriptor) makes no edge. The kind is the one the graph's node carries: `fromBundle` creates every
	 * concept node first and keeps the first kind it saw, so a target the resolver reports `missing` whose id is a
	 * concept id (a dotted bare link such as `v1.2` beside `v1.2.md`) is a `concept` here too.
	 */
	static readonly documentEdges = (concept: LoadedConcept, targets: LinkTargets): ReadonlyArray<DocumentLink> =>
		edgesOf(concept, targets).map((edge) => ({
			from: concept.id,
			to: edge.to,
			kind: targets.concepts.has(edge.to) ? "concept" : edge.kind,
			data: edge.data,
		}));

	/**
	 * Pure. Body links come from `document.links`, path fields from the frontmatter (D-23, D-24).
	 * Placeholder `missing` nodes are added before their edge because `Graph.addEdge` throws on an absent endpoint.
	 */
	static readonly fromBundle = (bundle: LoadedBundle): LinkGraph => {
		const lookup = indexOf(bundle);
		const index = new Map<string, EffectGraph.NodeIndex>();
		const graph = EffectGraph.directed<GraphNode, GraphEdge>((mutable) => {
			const node = (id: string, kind: GraphNodeKind): EffectGraph.NodeIndex => {
				const found = index.get(id);
				if (found !== undefined) return found;
				const created = EffectGraph.addNode(mutable, { id, kind });
				index.set(id, created);
				return created;
			};
			for (const id of bundle.concepts.keys()) node(id, "concept");
			for (const [id, concept] of bundle.concepts) {
				const from = node(id, "concept");
				for (const edge of edgesOf(concept, lookup))
					EffectGraph.addEdge(mutable, from, node(edge.to, edge.kind), edge.data);
			}
		});
		return LinkGraph._make(graph, index);
	};
}
