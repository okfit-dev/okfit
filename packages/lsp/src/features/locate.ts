/**
 * Position and identity helpers navigation handlers share: LSP position to
 * text offset, the outgoing edge at an offset, and a concept's definition
 * location (decision 5 of the phase 4 plan).
 *
 * @packageDocumentation
 */

import { LspUri } from "@effected/lsp";
import type { SourceIndex } from "@effected/source";
import { LineIndex } from "@effected/source";
import type { GraphLink, LinkGraph, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { ConceptId, DiagnosticRange } from "@okfit/core";
import { conceptFor, referenceValues } from "@okfit/engine";
import { Option } from "effect";
import { URI_OPTIONS } from "../convert/platform.js";
import { toLspLocation } from "../convert/range.js";
import type { Location, Position } from "../protocol/types.js";

/** Drops every trailing `/` without a regex (a `/\/+$/` pattern is quadratic on a long run of slashes). */
const stripTrailingSlashes = (path: string): string => {
	let end = path.length;
	while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end -= 1;
	return path.slice(0, end);
};

/**
 * Posix-normalizes `root` (backslashes to forward slashes, no trailing
 * slash) and joins `relative` onto it with one `/`. Mirrors the
 * normalisation the engine's own `session/concept.ts` applies to
 * `bundle.root`, the same `@effected/walker` `PosixPath` rules
 * core uses. Shared with `features/navigation.ts`; not in the public barrel.
 *
 * @internal
 */
export const absolutePathOf = (root: string, relative: string): string => {
	const normalizedRoot = stripTrailingSlashes(root.split("\\").join("/"));
	return `${normalizedRoot}/${relative}`;
};

/**
 * The loaded concept at `absolutePath`, delegating to the engine's
 * `conceptFor` -- the one path-to-concept lookup every navigation handler
 * shares.
 *
 * @internal
 */
export const conceptAtPath = (bundle: LoadedBundle, absolutePath: string): Option.Option<LoadedConcept> =>
	conceptFor(bundle, absolutePath);

/**
 * An LSP position component as an integer. The client is untrusted and `LineIndex` throws a `RangeError` on a
 * non-integer, so `NaN` reads as `0`, a fraction truncates and an infinity saturates -- the index then clamps.
 */
const toInteger = (value: number): number =>
	Number.isNaN(value) ? 0 : Math.trunc(Math.max(Number.MIN_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, value)));

/**
 * `position` (LSP: zero-based line, UTF-16 character) as an offset into
 * `text`, or into the text a line index was built over. A string is scanned on
 * every call; a caller answering more than one position over one document
 * passes the document's `lineIndex` instead. Walks the text line by line the way core's `DiagnosticRange.fromOffset` (the kit's `LineIndex`) counts
 * them -- `\n`, `\r` and `\r\n` each count as one line break -- so this is
 * exactly the inverse of `DiagnosticRange.fromOffset`'s line/character
 * mapping. `position.character` is added as-is, in UTF-16 code units, which
 * is how a JavaScript string already indexes, so an astral character
 * earlier on the line needs no special handling. A character past the end
 * of its line clamps to that line's end, never the next line's start.
 *
 * @internal
 */
export const offsetOf = (text: string | SourceIndex, position: Position): number =>
	(typeof text === "string" ? LineIndex.make(text) : text).offsetAt({
		line: toInteger(position.line),
		character: toInteger(position.character),
	});

/**
 * The edge, among every outgoing edge of the concept at `bundleRelativePath`,
 * whose recorded position contains `offset`; ties (an offset inside two
 * overlapping spans) are broken by the shorter span. `None` when
 * `bundleRelativePath` is not a concept id, the concept has no outgoing
 * edges, or none of them locate `offset`.
 *
 * @internal
 */
export const edgeAt = (graph: LinkGraph, bundleRelativePath: string, offset: number): Option.Option<GraphLink> => {
	const id = ConceptId.fromPath(bundleRelativePath);
	if (Option.isNone(id)) return Option.none();
	let best: GraphLink | undefined;
	let bestPosition: DiagnosticRange | undefined;
	for (const link of graph.edges) {
		if (link.from !== id.value) continue;
		const position = link.data.position;
		if (position === undefined) continue;
		if (offset < position.offset || offset >= position.offset + position.length) continue;
		if (bestPosition === undefined || position.length < bestPosition.length) {
			best = link;
			bestPosition = position;
		}
	}
	return best === undefined ? Option.none() : Option.some(best);
};

/**
 * The written reference (a frontmatter path field or a body link destination) of the concept at `conceptPath` whose
 * range contains `offset`: the values `okfit validate` reads as possible named references, found by the engine's own
 * enumeration. `None` when `offset` is on none of them.
 *
 * @internal
 */
export const referenceAt = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	conceptPath: string,
	offset: number,
): Option.Option<{ readonly value: string }> => {
	const found = referenceValues(bundle, config).find(
		(entry) =>
			entry.file === conceptPath &&
			entry.range !== undefined &&
			offset >= entry.range.offset &&
			offset < entry.range.offset + entry.range.length,
	);
	return found === undefined ? Option.none() : Option.some({ value: found.value });
};

/**
 * `conceptId`'s definition location (decision 5 of the phase 4 plan): its
 * first depth-1 heading's range when it has one, else its frontmatter
 * block, else the file's very start (`0:0`). `None` when `conceptId` is not
 * loaded in `bundle`.
 *
 * @internal
 */
export const definitionOf = (bundle: LoadedBundle, conceptId: ConceptId): Option.Option<Location> => {
	const concept = bundle.concepts.get(conceptId);
	if (concept === undefined) return Option.none();
	const h1 = concept.document.findAll("heading").find((heading) => heading.depth === 1);
	const range =
		h1 !== undefined
			? DiagnosticRange.fromDocument(
					concept.document,
					h1.position.start.offset,
					h1.position.end.offset - h1.position.start.offset,
				)
			: (DiagnosticRange.forFrontmatterPath(concept.document, []) ??
				DiagnosticRange.make({ offset: 0, length: 0, line: 0, character: 0 }));
	const uri = LspUri.fromPath(absolutePathOf(bundle.root, ConceptId.toPath(conceptId)), URI_OPTIONS);
	return Option.some(toLspLocation(uri, concept.document.lineIndex, range));
};
