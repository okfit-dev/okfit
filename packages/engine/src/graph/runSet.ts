import type { BundleLoadError, ConceptId, LinkGraph, LoadedBundle } from "@okfit/core";
import { Graph } from "@okfit/core";
import type { FileSystem, PlatformError } from "effect";
import { Effect, Option, Path } from "effect";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { LoadedSet } from "../validate/references.js";
import { loadSet, referenceContextFor, referenceValues, resolveReference } from "../validate/references.js";
import { realOrAbsent, stripSuffix, withinRoot } from "../validate/repository.js";

/**
 * A concept of a set: the bundle's name beside the concept's id. The id keeps its type and meaning (a bundle-relative
 * path without `.md`); nothing is folded into one string.
 *
 * @public
 */
export interface ConceptRef {
	readonly bundle: string;
	readonly id: string;
}

/**
 * One edge between concepts of two bundles. `reference` is a named reference (`kit:decisions/x.md`) that resolved to a
 * concept; `sibling` is a relative link that leaves its bundle and lands on a concept of another loaded bundle. `link`
 * is reserved for an edge inside one bundle; a cross edge is never `link`.
 *
 * @public
 */
export interface SetGraphEdge {
	readonly from: ConceptRef;
	readonly to: ConceptRef;
	readonly via: "link" | "reference" | "sibling";
}

/**
 * The link graph of a set: each selected bundle's own graph, unchanged, and the edges that cross bundles.
 *
 * @public
 */
export interface SetGraph {
	/** Per selected bundle, by name. */
	readonly graphs: ReadonlyMap<string, LinkGraph>;
	/**
	 * Edges between bundles only, every one whose source concept is in a selected bundle, ordered by source then target.
	 * No two are equal: a link repeated in one concept is one edge.
	 */
	readonly cross: ReadonlyArray<SetGraphEdge>;
}

/**
 * What {@link runSetGraph} produced: the selected present bundles as loaded, and their graph.
 *
 * @public
 */
export interface SetGraphResult {
	readonly loaded: ReadonlyArray<{ readonly entry: BundleEntry; readonly bundle: LoadedBundle }>;
	/** Every present bundle of the set by name, selected or not: what a cross edge's far end is read from. */
	readonly present: ReadonlyMap<string, LoadedBundle>;
	/** The mounted code repositories' bundles that could not be read, so the graph holds nothing of them. */
	readonly unread: NonNullable<LoadedSet["unread"]>;
	readonly graph: SetGraph;
}

/** What to build the graph of: the bundles of `set` that `bundles` names (from `selectBundles`). @public */
export interface SetGraphOptions {
	readonly set: BundleSet;
	readonly bundles: ReadonlyArray<BundleEntry>;
	/** The bundles asked for by name: one of them that cannot be read fails the run. */
	readonly asked?: ReadonlyArray<BundleEntry>;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const ordered = (a: SetGraphEdge, b: SetGraphEdge): number =>
	compare(a.from.bundle, b.from.bundle) ||
	compare(a.from.id, b.from.id) ||
	compare(a.to.bundle, b.to.bundle) ||
	compare(a.to.id, b.to.id) ||
	compare(a.via, b.via);

/** `raw` percent-decoded, or as written when it is not valid percent-encoding. @internal */
export const percentDecode = (raw: string): string => {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
};

/**
 * Where a relative link into another bundle lands: the concept, and the pair of roots that led to it.
 *
 * @internal
 */
export interface SiblingTarget {
	readonly ref: ConceptRef;
	/** The target bundle's root and the linking bundle's root, both as written or both real: whichever pair matched. */
	readonly root: string;
	readonly from: string;
}

/**
 * The concept of another loaded bundle that the relative link `url`, written in `file` of `entry`, lands on.
 * Containment is by lexical path first and by real root second (a bundle reached through a symlinked checkout), and only
 * the roots of loaded bundles are resolved: the target itself is matched against the other bundle's concept table and is
 * never stat'ed.
 *
 * @internal
 */
export const siblingTarget = (
	entry: Pick<BundleEntry, "root">,
	file: string,
	url: string,
	set: LoadedSet,
): Effect.Effect<SiblingTarget | undefined, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const target = percentDecode(stripSuffix(url.trim()));
		if (target === "") return undefined;
		// The target as a path under the bundle root: rooted (`/x`) from the root, otherwise from the linking file.
		const written = target.startsWith("/") ? target.slice(1) : path.join(path.dirname(file), target);
		const realOwn = yield* realOrAbsent(entry.root);
		const spellings = [
			{ own: entry.root, rootOf: (other: string) => Effect.succeed(Option.some(other)) },
			...(Option.isSome(realOwn) ? [{ own: realOwn.value, rootOf: (other: string) => realOrAbsent(other) }] : []),
		];
		for (const spelling of spellings) {
			const absolute = path.resolve(spelling.own, written);
			for (const [root, { name, bundle }] of set.loaded) {
				if (root === entry.root) continue;
				const base = yield* spelling.rootOf(root);
				if (Option.isNone(base) || !withinRoot(base.value, absolute, path)) continue;
				const rel = path.relative(base.value, absolute).split(path.sep).join("/");
				// The same lookup a link makes: the written `.md` file, or a bare name that gains the extension.
				const id = rel.endsWith(".md") ? rel.slice(0, -3) : rel.includes(".") ? undefined : rel;
				if (id !== undefined && bundle.concepts.has(id as ConceptId))
					return { ref: { bundle: name, id }, root: base.value, from: spelling.own };
			}
		}
		return undefined;
	});

/**
 * Builds the link graph of a set: every selected bundle's own graph and the edges that cross bundles.
 *
 * @remarks
 * Unlike `runSet`, loads every present bundle of the set, so a link can land in any of them; `loaded` and `graphs` hold
 * the selected present bundles, and `cross` every edge whose source is in one of them. An edge whose target bundle is
 * not selected is still reported, with that bundle's name. The edges: a `reference` for each value of the bundle's
 * concepts (frontmatter path fields and body links, the enumeration the `references` check uses) that resolves to a concept of
 * a different bundle, and a `sibling` for each relative body link the bundle's own graph classes `external` whose target
 * is a concept of another loaded bundle. Edges with the same source, target and `via` are reported once, however often
 * the concept repeats the link. A target that is absent, not a concept, or in a bundle that is not mounted adds
 * no edge and no diagnostic. A bundle that fails to load fails the whole run, but for a mounted code repository's own one, which is
 * listed in `unread` unless `asked` holds it.
 *
 * @public
 */
export const runSetGraph = (
	options: SetGraphOptions,
): Effect.Effect<SetGraphResult, BundleLoadError | PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const loadedSet = yield* loadSet(options.set, options.asked);
		const loaded: Array<{ readonly entry: BundleEntry; readonly bundle: LoadedBundle }> = [];
		for (const entry of options.bundles) {
			const own = loadedSet.loaded.get(entry.root);
			if (entry.state === "present" && own !== undefined) loaded.push({ entry, bundle: own.bundle });
		}
		const graphs = new Map<string, LinkGraph>();
		const cross: Array<SetGraphEdge> = [];
		for (const { entry, bundle } of loaded) {
			graphs.set(entry.name, Graph.fromBundle(bundle));
			const context = referenceContextFor(entry, loadedSet);
			if (context.references.size > 0) {
				for (const found of referenceValues(bundle, entry.config)) {
					const resolution = yield* resolveReference(context, found.value);
					if (resolution._tag !== "concept" || resolution.bundle === entry.name) continue;
					cross.push({
						from: { bundle: entry.name, id: found.file.slice(0, -3) },
						to: { bundle: resolution.bundle, id: resolution.id },
						via: "reference",
					});
				}
			}
			if (loadedSet.loaded.size < 2) continue;
			for (const [, concept] of bundle.concepts) {
				for (const link of concept.document.links) {
					const type = link.node.type;
					if (link.url === undefined || (type !== "link" && type !== "image" && type !== "definition")) continue;
					if (Graph.resolve(bundle, concept.path, link.url)._tag !== "external") continue;
					const to = yield* siblingTarget(entry, concept.path, link.url, loadedSet);
					if (to !== undefined)
						cross.push({ from: { bundle: entry.name, id: concept.id }, to: to.ref, via: "sibling" });
				}
			}
		}
		const present = new Map<string, LoadedBundle>();
		for (const { name, bundle } of loadedSet.loaded.values()) present.set(name, bundle);
		// `ordered` compares every field of an edge, so equal edges are neighbours once sorted.
		const distinct = cross.toSorted(ordered).filter((edge, i, sorted) => {
			const before = sorted[i - 1];
			return before === undefined || ordered(before, edge) !== 0;
		});
		return { loaded, present, unread: loadedSet.unread ?? [], graph: { graphs, cross: distinct } };
	});
