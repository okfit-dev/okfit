/**
 * `registerNavigation`: `textDocument/documentLink`, `textDocument/definition`
 * and `textDocument/references` over the session's last-loaded snapshot
 * (decision 4 of the phase 4 plan -- no revalidate is ever triggered or
 * awaited here; every handler runs on the transport's request fiber, never
 * the notification queue, since a request answers whatever the last
 * revalidate produced).
 *
 * @packageDocumentation
 */

import { LspUri } from "@effected/lsp";
import type { ConceptId, LinkGraph, LoadedBundle, OkfitConfig } from "@okfit/core";
import { DiagnosticRange } from "@okfit/core";
import type { FileSystem, Path } from "effect";
import { Effect, Option } from "effect";
import { bomAt, fromBufferPosition, toBufferLocation, toBufferRange } from "../convert/bom.js";
import { URI_OPTIONS } from "../convert/platform.js";
import { toLspRange } from "../convert/range.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type {
	DefinitionParams,
	DocumentLink,
	DocumentLinkParams,
	Location,
	ReferenceParams,
} from "../protocol/types.js";
import type { OpenDocuments } from "../session/documents.js";
import type { SessionHandle, SessionRegistryShape } from "../session/registry.js";
import { referenceTargetAt } from "./crossBundle.js";
import { absolutePathOf, conceptAtPath, definitionOf, edgeAt, offsetOf } from "./locate.js";

/** RFC 3986 scheme or `://` anywhere -- mirrors core's `internal/links.ts` `isUrl` exactly, kept in sync by hand since that helper is `@internal` and not in core's public barrel. */
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]+:/i;
const isUrlLike = (raw: string): boolean => raw.includes("://") || URL_SCHEME_RE.test(raw);

interface OwnedSnapshot {
	readonly handle: SessionHandle;
	readonly config: OkfitConfig;
	readonly bundle: LoadedBundle;
	readonly graph: LinkGraph;
}

/** The owning session's last-loaded bundle and graph for `path`; `None` when there is no session or no revalidate has completed yet. */
const snapshotFor = (registry: SessionRegistryShape, path: string): Effect.Effect<Option.Option<OwnedSnapshot>> =>
	Effect.gen(function* () {
		const owner = yield* registry.sessionAt(path);
		if (Option.isNone(owner)) return Option.none();
		const bundle = yield* owner.value.session.bundle();
		const graph = yield* owner.value.session.graph();
		if (Option.isNone(bundle) || Option.isNone(graph)) return Option.none();
		return Option.some({
			handle: owner.value,
			config: owner.value.session.config(),
			bundle: bundle.value,
			graph: graph.value,
		});
	});

/** Every document link in the concept at `path`: graph edges to a `concept`/`file` target, plus raw body links whose URL is a URL (never a graph edge -- `Graph.fromBundle` drops URL, self, external and descriptor links before building edges). */
const documentLinksOf = (
	bundle: LoadedBundle,
	graph: LinkGraph,
	path: string,
	bom: boolean,
): ReadonlyArray<DocumentLink> => {
	const concept = conceptAtPath(bundle, path);
	if (Option.isNone(concept)) return [];
	const { id, document } = concept.value;
	const links: Array<{ readonly range: DiagnosticRange; readonly target: string }> = [];

	for (const edge of graph.edges) {
		if (edge.from !== id) continue;
		const position = edge.data.position;
		if (position === undefined) continue;
		const targetNode = graph.node(edge.to);
		if (Option.isNone(targetNode) || targetNode.value.kind === "missing") continue;
		const relative = targetNode.value.kind === "concept" ? `${targetNode.value.id}.md` : targetNode.value.id;
		links.push({ range: position, target: LspUri.fromPath(absolutePathOf(bundle.root, relative), URI_OPTIONS) });
	}

	for (const link of document.links) {
		if (link.url === undefined || link.node.type === "linkReference" || link.node.type === "imageReference") continue;
		const trimmed = link.url.trim();
		if (!isUrlLike(trimmed)) continue;
		const { start, end } = link.node.position;
		links.push({
			range: DiagnosticRange.fromDocument(document, start.offset, end.offset - start.offset),
			target: link.url,
		});
	}

	return links.map(({ range, target }) => ({
		range: toBufferRange(toLspRange(document.lineIndex, range), bom),
		target,
	}));
};

/**
 * Wires `textDocument/documentLink`, `textDocument/definition` and
 * `textDocument/references` onto `transport`, each answering from
 * `registry`'s last-loaded snapshot: `registry.sessionFor(path)` then
 * `session.bundle()`/`session.graph()`. A missing session, an unloaded
 * bundle or graph, a non-`file:` URI, or a path outside every bundle root
 * all answer `null`/`[]` -- none of them ever schedules or waits on a
 * revalidate. Ranges are the editor's and incoming positions are mapped back
 * from it: a file whose open buffer (`documents`) starts with a BOM has its
 * line-0 positions one character further right.
 *
 * @public
 */
export const registerNavigation = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
	documents: OpenDocuments,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
		yield* transport.onRequest<DocumentLinkParams, ReadonlyArray<DocumentLink>>("textDocument/documentLink", (params) =>
			Effect.gen(function* () {
				const path = LspUri.toPath(params.textDocument.uri, URI_OPTIONS);
				if (Option.isNone(path)) return [];
				const snapshot = yield* snapshotFor(registry, path.value);
				if (Option.isNone(snapshot)) return [];
				const bom = yield* bomAt(documents, path.value);
				return documentLinksOf(snapshot.value.bundle, snapshot.value.graph, path.value, bom);
			}),
		);

		yield* transport.onRequest<DefinitionParams, Location | null>("textDocument/definition", (params) =>
			Effect.gen(function* () {
				const path = LspUri.toPath(params.textDocument.uri, URI_OPTIONS);
				if (Option.isNone(path)) return null;
				const snapshot = yield* snapshotFor(registry, path.value);
				if (Option.isNone(snapshot)) return null;
				const { handle, config, bundle, graph } = snapshot.value;
				const concept = conceptAtPath(bundle, path.value);
				if (Option.isNone(concept)) return null;
				const text = concept.value.document.source;
				const position = fromBufferPosition(params.position, yield* bomAt(documents, path.value));
				const offset = offsetOf(text, position);
				// A named reference into another bundle of the set lands in that bundle's file.
				const crossed = yield* referenceTargetAt(registry, handle, bundle, config, concept.value.path, offset).pipe(
					Effect.provideContext(platform),
				);
				if (Option.isSome(crossed)) {
					const target = crossed.value;
					if (target._tag === "file") {
						return yield* toBufferLocation(documents, {
							uri: LspUri.fromPath(target.absolute, URI_OPTIONS),
							range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
						});
					}
					const location = definitionOf(target.bundle, target.concept.id);
					return Option.isNone(location) ? null : yield* toBufferLocation(documents, location.value);
				}
				const edge = edgeAt(graph, concept.value.path, offset);
				if (Option.isNone(edge)) return null;
				const targetNode = graph.node(edge.value.to);
				if (Option.isNone(targetNode) || targetNode.value.kind === "missing") return null;
				if (targetNode.value.kind === "concept") {
					const location = definitionOf(bundle, targetNode.value.id as ConceptId);
					return Option.isNone(location) ? null : yield* toBufferLocation(documents, location.value);
				}
				const uri = LspUri.fromPath(absolutePathOf(bundle.root, targetNode.value.id), URI_OPTIONS);
				return yield* toBufferLocation(documents, {
					uri,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
				});
			}),
		);

		yield* transport.onRequest<ReferenceParams, ReadonlyArray<Location>>("textDocument/references", (params) =>
			Effect.gen(function* () {
				const path = LspUri.toPath(params.textDocument.uri, URI_OPTIONS);
				if (Option.isNone(path)) return [];
				const snapshot = yield* snapshotFor(registry, path.value);
				if (Option.isNone(snapshot)) return [];
				const { bundle, graph } = snapshot.value;
				const concept = conceptAtPath(bundle, path.value);
				if (Option.isNone(concept)) return [];
				const id = concept.value.id;
				const locations: Array<Location> = [];
				for (const edge of graph.edges) {
					if (edge.to !== id || edge.from === edge.to) continue;
					const position = edge.data.position;
					if (position === undefined) continue;
					const referrer = bundle.concepts.get(edge.from as ConceptId);
					if (referrer === undefined) continue;
					locations.push(
						yield* toBufferLocation(documents, {
							uri: LspUri.fromPath(absolutePathOf(bundle.root, `${edge.from}.md`), URI_OPTIONS),
							range: toLspRange(referrer.document.lineIndex, position),
						}),
					);
				}
				if (params.context.includeDeclaration) {
					const declaration = definitionOf(bundle, id);
					if (Option.isSome(declaration)) locations.push(yield* toBufferLocation(documents, declaration.value));
				}
				return locations;
			}),
		);
	});
