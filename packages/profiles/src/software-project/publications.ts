import type {
	AnyCheck,
	Diagnostic,
	DiagnosticSeverity,
	LoadedBundle,
	LoadedConcept,
	ProfileApi,
	ReferencedConcepts,
} from "@okfit/core";
import { ConceptId } from "@okfit/core";
import { Option } from "effect";
import { Derivation } from "../Derivation.js";
import { ProfileKeys } from "../ProfileKeys.js";
import { PUBLICATION_TYPE, Publications, SURFACE_TYPE } from "../Publications.js";

const DRIFT = "software-project/publication-drift";
const ORPHAN = "software-project/publication-orphan";

const { isNamedSource, resolveRef, rendersOf } = Publications;

const compare = (a: Diagnostic, b: Diagnostic): number =>
	a.file < b.file ? -1 : a.file > b.file ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0;

/** A severity a finding may carry, or `off` for a code that is not reported. */
type Severity = DiagnosticSeverity | "off";

/**
 * Every finding of every Publication in `bundle`, sorted by file then code: the body of `software-project/publications`. A source
 * that is a concept of another bundle is judged by its digest in `referenced`. A code at `off` is not reported, and when
 * drift is `off` no digest is computed.
 */
const publicationFindings = (
	api: ProfileApi,
	bundle: LoadedBundle,
	referenced: ReferencedConcepts,
	driftSeverity: Severity,
	orphanSeverity: Severity,
) =>
	api.Effect.gen(function* () {
		const diagnostics: Array<Diagnostic> = [];
		const push = (
			concept: LoadedConcept,
			code: typeof DRIFT | typeof ORPHAN,
			severity: "error" | "warning" | "info",
			message: string,
			path: ReadonlyArray<string | number>,
		): void => {
			const range = api.DiagnosticRange.forFrontmatterPath(concept.document, path);
			diagnostics.push(
				api.Diagnostic.make({ file: concept.path, code, severity, message, ...(range === undefined ? {} : { range }) }),
			);
		};
		for (const [id, concept] of bundle.concepts) {
			if (concept.frontmatter.type !== PUBLICATION_TYPE) continue;
			const resource = String(concept.frontmatter.raw.resource ?? concept.path);
			if (orphanSeverity !== "off") {
				const surface = concept.frontmatter.raw[ProfileKeys.surface];
				// An absent surface is `required-key-missing`'s to report.
				if (surface !== undefined) {
					const target =
						typeof surface === "string"
							? Option.match(ConceptId.normalize(resolveRef(concept.path, surface)), {
									onNone: () => undefined,
									onSome: (key) => bundle.concepts.get(key),
								})
							: undefined;
					if (target === undefined) {
						push(
							concept,
							ORPHAN,
							orphanSeverity,
							`${ProfileKeys.surface} ${JSON.stringify(surface)} does not resolve to a concept in the bundle`,
							[ProfileKeys.surface],
						);
					} else if (target.frontmatter.type !== SURFACE_TYPE) {
						push(
							concept,
							ORPHAN,
							orphanSeverity,
							`${ProfileKeys.surface} ${JSON.stringify(surface)} resolves to a concept of type ${JSON.stringify(target.frontmatter.type)}, not ${SURFACE_TYPE}`,
							[ProfileKeys.surface],
						);
					}
				}
			}
			const renders = rendersOf(concept);
			if (renders === undefined) {
				if (orphanSeverity !== "off") {
					push(concept, ORPHAN, orphanSeverity, `${ProfileKeys.renders} must be a list of { path, body } entries`, [
						ProfileKeys.renders,
					]);
				}
				continue;
			}
			if (renders.length === 0) {
				if (orphanSeverity !== "off") {
					push(concept, ORPHAN, orphanSeverity, `${ProfileKeys.renders} must name at least one source`, [
						ProfileKeys.renders,
					]);
				}
				continue;
			}
			const stale: Array<string> = [];
			for (const entry of renders) {
				const sourceId = resolveRef(concept.path, entry.path);
				const source = Option.match(ConceptId.normalize(sourceId), {
					onNone: () => undefined,
					onSome: (key) => bundle.concepts.get(key),
				});
				const named = source === undefined && isNamedSource(entry.path) ? entry.path.trim() : undefined;
				const elsewhere = named === undefined ? undefined : referenced.get(named);
				if (source === undefined && elsewhere === undefined) {
					// A `<name>:<path>` source that is no concept of a loaded bundle is the engine's `references` check to judge:
					// it knows which names the bundle declares.
					if (named === undefined && orphanSeverity !== "off") {
						push(
							concept,
							ORPHAN,
							orphanSeverity,
							`${ProfileKeys.renders}[${entry.index}].path ${JSON.stringify(entry.path)} does not resolve to a concept in the bundle`,
							[ProfileKeys.renders, entry.index, "path"],
						);
					}
					continue;
				}
				if (driftSeverity === "off") continue;
				// A source in another bundle goes by the text of the page alone: that bundle may be private.
				const name = named ?? sourceId;
				if (entry.body === undefined) {
					stale.push(`${name} (never stamped)`);
					continue;
				}
				const current = source === undefined ? elsewhere?.body : yield* Derivation.bodyDigest(source.document.source);
				if (current !== entry.body) stale.push(`${name} (changed)`);
			}
			if (stale.length > 0 && driftSeverity !== "off") {
				push(
					concept,
					DRIFT,
					driftSeverity,
					`Rendered page ${resource} is stale against: ${stale.join(", ")}; re-render it, then run okfit sync --publication ${id}`,
					[ProfileKeys.renders],
				);
			}
		}
		return diagnostics.sort(compare);
	});

/**
 * `software-project/publications`: `publication-orphan` when an `x-okfit-surface` or `x-okfit-renders[].path` does not
 * resolve to a bundle concept (or `renders` is malformed), and `publication-drift` when a rendered source's body digest
 * no longer matches the stamped `x-okfit-renders[].body`. A source written as a named reference (`<name>:<path>`) that is
 * no concept of the bundle drifts by the digest `Facts.ReferencedConcepts` gives for it; one that is not there is left to
 * the engine's `references` check. Memoized over the assembled bundle, which holds every source of its own a page renders,
 * and that fact, so it reads nothing on disk and needs only `Digest`; it reruns when any document moves or a referenced
 * concept's body does. The runner gives each finding its configured severity and drops an `off` one, and tells the check which
 * of its codes are `off`, so with drift `off` it hashes no source.
 */
export const publicationsCheck = (api: ProfileApi): AnyCheck =>
	api.Check.make({
		id: "software-project/publications",
		codes: [DRIFT, ORPHAN],
		source: "profile",
		scope: "bundle",
		status: "implemented",
		kind: "memoized",
		reads: { bundle: api.Facts.Bundle, referenced: api.Facts.ReferencedConcepts },
		run: ({ values: { bundle, referenced }, off }) =>
			publicationFindings(
				api,
				bundle,
				referenced,
				off?.has(DRIFT) === true ? "off" : "warning",
				off?.has(ORPHAN) === true ? "off" : "error",
			),
	});
