import { Effect } from "effect";
import type { LoadedConcept, ParsedFile } from "./Bundle.js";
import type { CheckReads, ReadValues } from "./Check.js";
import { Check } from "./Check.js";
import type { DiagnosticRange, LintCode } from "./Diagnostic.js";
import { Diagnostic } from "./Diagnostic.js";
import { Facts } from "./Facts.js";
import { Graph } from "./Graph.js";
import {
	actorEmailFindings,
	actorPrefixUnknownFindings,
	generatedMissingFindings,
	verifiedActorUnknownFindings,
} from "./internal/checks/actors.js";
import {
	anchorLabel,
	anchorMessage,
	danglingMessage,
	isAnchorChecked,
	selfAnchorFindings,
} from "./internal/checks/brokenLinks.js";
import { computationMissingFindings } from "./internal/checks/computation.js";
import { footnoteSourceUnknownFindings, footnoteUndefinedFindings } from "./internal/checks/footnotes.js";
import type { Located } from "./internal/checks/located.js";
import { nonConceptUnlistedFindings } from "./internal/checks/nonConcept.js";
import { supersededByOrphanFindings, supersededByUnresolvedFindings } from "./internal/checks/supersession.js";
import {
	fieldValueUnknownFindings,
	requireVerifiedUnmetFindings,
	requiredKeyMissingFindings,
	unknownTypeFindings,
} from "./internal/checks/typeRules.js";
import {
	generatedAtFutureFindings,
	staleFindings,
	statusMissingFindings,
	verifiedBeforeChangeFindings,
} from "./internal/checks/verification.js";
import { OkfVersion } from "./OkfVersion.js";

/** A finding as a check gives it: an `error`, which the runner re-severities by code. */
const found = (file: string, code: LintCode, message: string, range: DiagnosticRange | undefined): Diagnostic =>
	Diagnostic.make({ file, code, severity: "error", message, ...(range === undefined ? {} : { range }) });

/**
 * A memoized, document-scope check of one lint code over one concept: it reads the document's parse and the facts in
 * `reads`, and a document that is not a concept (no frontmatter, no type, an index or a log) yields nothing. `body` is
 * the function the lint rule of the same code calls over every concept. `id` is the code unless a code has more than one
 * check.
 */
const conceptCheck = <T extends CheckReads>(
	code: LintCode,
	reads: T,
	body: (concept: LoadedConcept, values: ReadValues<T>) => ReadonlyArray<Located>,
	id: string = code,
) =>
	Check.make({
		id,
		codes: [code],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { ...reads, document: Facts.Document },
		run: ({ values }) =>
			Effect.sync(() => {
				const concept = (values as { readonly document: ParsedFile }).document.concept;
				return concept === undefined
					? []
					: body(concept, values as unknown as ReadValues<T>).map((entry) =>
							found(concept.path, code, entry.message, entry.range),
						);
			}),
	});

/**
 * Core's own checks, ported from the lint rules one at a time.
 *
 * @internal
 */
export const CoreChecks = {
	/** `unknown-type` for one document: a type the config does not declare. Reads `Facts.TypeRules`. */
	unknownType: conceptCheck("unknown-type", { rules: Facts.TypeRules }, (concept, { rules }) =>
		unknownTypeFindings(concept, rules),
	),
	/** `required-key-missing` for one document: a required key that is missing or empty. Reads `Facts.TypeRules`. */
	requiredKeyMissing: conceptCheck("required-key-missing", { rules: Facts.TypeRules }, (concept, { rules }) =>
		requiredKeyMissingFindings(concept, rules),
	),
	/** `field-value-unknown` for one document: a declared field holding a value outside its list. Reads `Facts.TypeRules`. */
	fieldValueUnknown: conceptCheck("field-value-unknown", { rules: Facts.TypeRules }, (concept, { rules }) =>
		fieldValueUnknownFindings(concept, rules),
	),
	/** `require-verified-unmet` for one document: a type that requires a verified entry has none. Reads `Facts.TypeRules`. */
	requireVerifiedUnmet: conceptCheck("require-verified-unmet", { rules: Facts.TypeRules }, (concept, { rules }) =>
		requireVerifiedUnmetFindings(concept, rules),
	),
	/** `verified-before-change` for one document: a verification older than the last change that cost the trust tier. */
	verifiedBeforeChange: conceptCheck("verified-before-change", {}, (concept) => verifiedBeforeChangeFindings(concept)),
	/** `status-missing` for one document: no status and no verified entry. */
	statusMissing: conceptCheck("status-missing", {}, (concept) => statusMissingFindings(concept)),
	/**
	 * `non-concept-unlisted` for one document that is not a concept: a file with no frontmatter or no type that no
	 * `[bundle] non_concepts` glob lists. Reads the document's own `frontmatter-missing` and `type-missing` load findings
	 * and `Facts.NonConcepts`; a concept yields nothing.
	 */
	nonConceptUnlisted: Check.make({
		id: "non-concept-unlisted",
		codes: ["non-concept-unlisted"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { document: Facts.Document, globs: Facts.NonConcepts },
		run: ({ values: { document, globs } }) =>
			Effect.sync(() =>
				document.concept !== undefined
					? []
					: nonConceptUnlistedFindings(document.diagnostics, globs).map((entry) =>
							found(entry.file, "non-concept-unlisted", entry.message, entry.range),
						),
			),
	}),
	/** `generated-missing` for one document: no `generated` block where `actors.agent` is configured. Reads `Facts.Actors`. */
	generatedMissing: conceptCheck("generated-missing", { actors: Facts.Actors }, (concept, { actors }) =>
		generatedMissingFindings(concept, actors),
	),
	/**
	 * `computation-missing` for one document: an Attested Computation with no computation. Reads `Facts.DeclaredVersion`,
	 * because the bundle's declared OKF version words the message (the document's own reading follows it already).
	 */
	computationMissing: conceptCheck(
		"computation-missing",
		{ declared: Facts.DeclaredVersion },
		(concept, { declared }) => computationMissingFindings(concept, OkfVersion.allowsLegacyFallbacks(declared)),
	),
	/** `generated-at-future` for one document: a `generated.at` later than the clock. Reads `Facts.Now`. */
	generatedAtFuture: conceptCheck("generated-at-future", { now: Facts.Now }, (concept, { now }) =>
		generatedAtFutureFindings(concept, now),
	),
	/** `actor-prefix-unknown` for one document: an actor with a prefix the spec does not define. */
	actorPrefixUnknown: conceptCheck("actor-prefix-unknown", {}, (concept) => actorPrefixUnknownFindings(concept)),
	/**
	 * The concept half of `actor-email` (id `actor-email-document`): an actor of the document that holds an `@`. The
	 * config half, `actors.humans` entries, has no check yet, so this one is not in the engine's registry: a code that is
	 * registered leaves the coarse step whole.
	 */
	actorEmailDocument: conceptCheck("actor-email", {}, (concept) => actorEmailFindings(concept), "actor-email-document"),
	/** `verified-actor-unknown` for one document: a human verifier no `actors.humans` entry lists. Reads `Facts.Actors`. */
	verifiedActorUnknown: conceptCheck("verified-actor-unknown", { actors: Facts.Actors }, (concept, { actors }) =>
		verifiedActorUnknownFindings(concept, actors),
	),
	/** `footnote-source-unknown` for one document: a footnote label that is no `sources[].id`. */
	footnoteSourceUnknown: conceptCheck("footnote-source-unknown", {}, (concept) =>
		footnoteSourceUnknownFindings(concept),
	),
	/** `footnote-undefined` for one document: a footnote referenced and never defined. */
	footnoteUndefined: conceptCheck("footnote-undefined", {}, (concept) => footnoteUndefinedFindings(concept)),
	/**
	 * `broken-links` for one document: each of its links whose target does not exist, each `#fragment` whose
	 * target heading is gone, and each self-anchor with no heading. Reads the document and the bundle's link
	 * targets, so it reruns for a document when its own text or a path or heading slug elsewhere changed. A
	 * `ParsedFile` that is not a concept yields nothing. Every finding is an `error`; the runner re-severities by code.
	 */
	brokenLinks: Check.make({
		id: "broken-links",
		codes: ["broken-links"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { document: Facts.Document, targets: Facts.LinkTargets },
		run: ({ values: { document, targets } }) =>
			Effect.sync(() => {
				const concept = document.concept;
				if (concept === undefined) return [];
				const edges = Graph.documentEdges(concept, targets);
				const dangling = edges
					.filter((edge) => edge.kind === "missing")
					.map((edge) => found(concept.path, "broken-links", danglingMessage(edge.data.raw), edge.data.position));
				const anchors = edges.flatMap((edge) => {
					const slugs = targets.slugs.get(edge.to);
					if (!isAnchorChecked(edge) || !targets.concepts.has(edge.to) || slugs === undefined) return [];
					const message = anchorMessage(edge.data.raw, slugs, anchorLabel(edge.data.field));
					return message === undefined ? [] : [found(concept.path, "broken-links", message, edge.data.position)];
				});
				const own = selfAnchorFindings(concept).map(({ message, position }) =>
					found(concept.path, "broken-links", message, position),
				);
				return [...dangling, ...anchors, ...own];
			}),
	}),
	/** `superseded-by-orphan` for one document: `superseded_by` set while the status is not deprecated. */
	supersededByOrphan: conceptCheck("superseded-by-orphan", {}, (concept) => supersededByOrphanFindings(concept)),
	/**
	 * `superseded-by-unresolved` for one deprecated document: a replacement that is not a concept. Resolves against
	 * `Facts.LinkTargets` (`Graph.resolveIn`), not the bundle.
	 */
	supersededByUnresolved: conceptCheck(
		"superseded-by-unresolved",
		{ targets: Facts.LinkTargets },
		(concept, { targets }) =>
			supersededByUnresolvedFindings(concept, (from, raw, field) => Graph.resolveIn(targets, from, raw, field)),
	),
	/** `stale` for one document: past its `stale_after` at the clock. Reads `Facts.Now`. */
	stale: conceptCheck("stale", { now: Facts.Now }, (concept, { now }) => staleFindings(concept, now)),
};
