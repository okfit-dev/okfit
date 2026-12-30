import { Effect } from "effect";
import type { LoadedConcept, ParsedFile } from "./Bundle.js";
import type { CheckReads, ReadValues } from "./Check.js";
import { Check } from "./Check.js";
import type { MarkdownCode } from "./CoreCode.js";
import type { LintCode } from "./Diagnostic.js";
import { Diagnostic, DiagnosticRange } from "./Diagnostic.js";
import type { DiagnosticFix } from "./DiagnosticFix.js";
import { Facts } from "./Facts.js";
import { Graph } from "./Graph.js";
import {
	actorEmailConfigFindings,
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
import { CITED_CONCEPT_CODE, citedConceptFindings } from "./internal/checks/citedConcepts.js";
import { computationMissingFindings } from "./internal/checks/computation.js";
import { configOkfVersionStaleFindings, configUnknownKeyFindings } from "./internal/checks/config.js";
import { footnoteSourceUnknownFindings, footnoteUndefinedFindings } from "./internal/checks/footnotes.js";
import { HARD_WRAPPED_CODE, hardWrapFindings } from "./internal/checks/hardWrap.js";
import { hiddenPathFindings } from "./internal/checks/hiddenPaths.js";
import { LOAD_DOCUMENT_CODES, LOAD_WALK_CODES, loadFindings } from "./internal/checks/load.js";
import type { Located } from "./internal/checks/located.js";
import { MARKDOWN_CODES, markdownFindings } from "./internal/checks/markdown.js";
import { missingIndexFindings } from "./internal/checks/missingIndex.js";
import { nonConceptUnlistedFindings } from "./internal/checks/nonConcept.js";
import { overrideUnmatchedFindings } from "./internal/checks/overrides.js";
import { scaffoldInvalidFindings } from "./internal/checks/scaffold.js";
import { SHAPE_CODES, shapeFindings, shapeOfType, shapeWordsFindings } from "./internal/checks/shape.js";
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
import type { DocumentProse } from "./Prose.js";
import type { StyleFinding } from "./Style.js";
import { Style } from "./Style.js";
import type { ResolvedStyle } from "./StyleBook.js";

const WALK_CODES: ReadonlySet<string> = new Set(LOAD_WALK_CODES);
const DOCUMENT_CODES: ReadonlySet<string> = new Set(LOAD_DOCUMENT_CODES);

/** The codes that are `off` when the caller names none. */
const NONE_OFF: ReadonlySet<string> = new Set();

/** A finding as a check gives it: an `error`, to which the runner gives its code's severity. */
const found = (
	file: string,
	code: LintCode | MarkdownCode,
	message: string,
	range: DiagnosticRange | undefined,
	fix?: DiagnosticFix,
): Diagnostic =>
	Diagnostic.make({
		file,
		code,
		severity: "error",
		message,
		...(range === undefined ? {} : { range }),
		...(fix === undefined ? {} : { fix }),
	});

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
				// `T` is open, so the type cannot see the `document` read added above.
				const read = values as ReadValues<T> & { readonly document: ParsedFile };
				const { concept } = read.document;
				return concept === undefined
					? []
					: body(concept, read).map((entry) => found(concept.path, code, entry.message, entry.range));
			}),
	});

/**
 * The check of one code of a writing style over one concept, by the checker `findings`. Reads `Facts.Style` and
 * `Facts.Prose`, and the prose is built only when a checker looks at it, which it does only for a style that has a rule for
 * it. Unlike any other check it gives each finding its rule's level, which the runner may keep.
 */
const styleCheck = (
	code: "style-avoid" | "style-sentence-length" | "style-paragraph-length",
	findings: (prose: DocumentProse, style: ResolvedStyle) => ReadonlyArray<StyleFinding>,
) =>
	Check.make({
		id: code,
		codes: [code],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { style: Facts.Style, prose: Facts.Prose, document: Facts.Document },
		run: ({ values: { style, prose, document } }) =>
			Effect.sync(() => {
				const { concept } = document;
				if (concept === undefined || style === undefined || prose === undefined) return [];
				return findings(prose, style).map(({ message, level, range }) =>
					Diagnostic.make({
						file: concept.path,
						code,
						severity: level === "warn" ? "warning" : "info",
						message,
						range: DiagnosticRange.fromDocument(concept.document, range.offset, range.length),
					}),
				);
			}),
	});

/**
 * A memoized, bundle-scope check of one lint code that reads facts of the bundle and not a document: `body` is the
 * function the lint rule of the same code calls. Its findings name no file (the config's own) unless `body` gives one.
 */
const bundleCheck = <T extends CheckReads>(
	code: LintCode,
	reads: T,
	body: (values: ReadValues<T>) => ReadonlyArray<Located & { readonly file?: string }>,
	id: string = code,
) =>
	Check.make({
		id,
		codes: [code],
		source: "core.lint",
		scope: "bundle",
		status: "implemented",
		kind: "memoized",
		reads,
		run: ({ values }) =>
			Effect.sync(() =>
				body(values as ReadValues<T>).map((entry) => found(entry.file ?? "", code, entry.message, entry.range)),
			),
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
	/** The concept half of `actor-email` (id `actor-email-document`): an actor of the document that holds an `@`. */
	actorEmailDocument: conceptCheck("actor-email", {}, (concept) => actorEmailFindings(concept), "actor-email-document"),
	/**
	 * The config half of `actor-email` (id `actor-email-config`): an `actors.humans` entry that holds an `@`. Reads
	 * `Facts.Actors`; its findings name no file.
	 */
	actorEmailConfig: bundleCheck(
		"actor-email",
		{ actors: Facts.Actors },
		({ actors }) => actorEmailConfigFindings(actors),
		"actor-email-config",
	),
	/**
	 * `config-unknown-key`: a key of the config okfit did not recognise: top-level, or one it ignored under a known table,
	 * such as a misspelt key of a shape table, or a lint key that sets nothing under the bundle's profile. Reads
	 * `Facts.ConfigFile` and `Facts.UnknownLintKeys`.
	 */
	configUnknownKey: bundleCheck(
		"config-unknown-key",
		{ configFile: Facts.ConfigFile, lintKeys: Facts.UnknownLintKeys },
		({ configFile, lintKeys }) =>
			configUnknownKeyFindings(
				configFile.extensionKeys,
				configFile.unknownPaths,
				lintKeys.map(({ message }) => message),
				configFile.replaced,
			),
	),
	/**
	 * `config-okf-version-stale`: the config's `okf_version` disagrees with the root index's declaration. Reads
	 * `Facts.ConfigFile` (the stated version and the config's path, which the message names) and `Facts.DeclaredVersion`.
	 */
	configOkfVersionStale: bundleCheck(
		"config-okf-version-stale",
		{ configFile: Facts.ConfigFile, declared: Facts.DeclaredVersion },
		({ configFile, declared }) => configOkfVersionStaleFindings(configFile.okfVersion, declared, configFile.path),
	),
	/**
	 * `override-unmatched`: a glob of an override that matches no file of the bundle, or an override that selects nothing.
	 * Reads `Facts.OverrideSelectors` and `Facts.Layout`; its findings name no file (the config's own).
	 */
	overrideUnmatched: bundleCheck(
		"override-unmatched",
		{ overrides: Facts.OverrideSelectors, layout: Facts.Layout },
		({ overrides, layout }) => overrideUnmatchedFindings(overrides, layout),
	),
	/**
	 * `scaffold-invalid`: a type whose scaffold cannot be built, so `okfit new` cannot make it. Reads `Facts.Scaffolds`, which
	 * holds each failure as a value; its findings name no file (the config's own).
	 */
	scaffoldInvalid: bundleCheck("scaffold-invalid", { scaffolds: Facts.Scaffolds }, ({ scaffolds }) =>
		scaffoldInvalidFindings(scaffolds),
	),
	/** `missing-index`: a directory that owes an `index.md` and has none. Reads `Facts.Layout`. */
	missingIndex: bundleCheck("missing-index", { layout: Facts.Layout }, ({ layout }) => missingIndexFindings(layout)),
	/**
	 * `path-hidden-character`: a file or directory name that holds a character a reader cannot see. Reads `Facts.Layout`; its
	 * findings name no file, and the message shows the character as a marker.
	 */
	pathHiddenCharacter: bundleCheck("path-hidden-character", { layout: Facts.Layout }, ({ layout }) =>
		hiddenPathFindings(layout.files),
	),
	/**
	 * The walk's own findings and the refused reads (`walk-unreadable`, `symlink-escape`, `read-changed`), as the load
	 * gave them. Reads `Facts.Walk`. Conformance-coded entries are not this check's (R4).
	 */
	loadWalk: Check.make({
		id: "load-walk",
		codes: LOAD_WALK_CODES,
		source: "core.lint",
		scope: "bundle",
		status: "implemented",
		kind: "memoized",
		reads: { walk: Facts.Walk },
		run: ({ values: { walk } }) => Effect.sync(() => loadFindings(walk, (code) => WALK_CODES.has(code))),
	}),
	/**
	 * The lint-coded findings one document's parse gave, in the order the load gave them: a concept's frontmatter
	 * families and values, a reserved file's metadata. Reads `Facts.Document`. Conformance-coded entries are not this
	 * check's (R4).
	 */
	loadDocument: Check.make({
		id: "load-document",
		codes: LOAD_DOCUMENT_CODES,
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { document: Facts.Document },
		run: ({ values: { document } }) =>
			Effect.sync(() => loadFindings(document.diagnostics, (code) => DOCUMENT_CODES.has(code))),
	}),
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
	 * `superseded-by-unresolved` for one deprecated document: a replacement that is not a concept. Reads
	 * `Facts.SupersededByTarget`, how this document's own `superseded_by` resolves, so it reruns when that resolution
	 * moves and not for a heading or a file it does not name.
	 */
	supersededByUnresolved: conceptCheck(
		"superseded-by-unresolved",
		{ resolved: Facts.SupersededByTarget },
		(concept, { resolved }) => supersededByUnresolvedFindings(concept, resolved),
	),
	/** `stale` for one document: past its `stale_after` at the clock. Reads `Facts.Now`. */
	stale: conceptCheck("stale", { now: Facts.Now }, (concept, { now }) => staleFindings(concept, now)),
	/**
	 * The `shape-*` codes for one document: how its heading outline departs from the shape its type declares (a missing
	 * or duplicated section, one out of order or unexpected, one that lacks what the shape requires of it, a missing
	 * lead). Reads the document, its ranged `Facts.Outline` (so a range is never stale) and the bundle's `Facts.Shapes`,
	 * from which it takes its own type's shape: a document that is no concept, or whose type declares no shape, yields
	 * nothing. Drafts are checked like any other.
	 */
	shape: Check.make({
		id: "shape",
		codes: SHAPE_CODES,
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { document: Facts.Document, outline: Facts.Outline, shapes: Facts.Shapes },
		run: ({ values: { document, outline, shapes } }) =>
			Effect.sync(() => {
				const { concept } = document;
				const shape = concept === undefined ? undefined : shapeOfType(shapes, concept.frontmatter.type);
				return concept === undefined || outline === undefined || shape === undefined
					? []
					: shapeFindings(concept, shape, outline).map((entry) =>
							found(concept.path, entry.code, entry.message, entry.range, entry.fix),
						);
			}),
	}),
	/**
	 * `shape-section-words` for one document: a section that holds fewer words than its shape's `min_words`. Reads what
	 * `shape` reads and `Facts.Prose`, which it looks at only for a section with a minimum.
	 */
	shapeWords: conceptCheck(
		"shape-section-words",
		{ outline: Facts.Outline, shapes: Facts.Shapes, prose: Facts.Prose },
		(concept, { outline, shapes, prose }) => {
			const shape = shapeOfType(shapes, concept.frontmatter.type);
			return outline === undefined || shape === undefined || prose === undefined
				? []
				: shapeWordsFindings(concept, shape, outline, prose);
		},
		"shape-words",
	),
	/** `style-avoid` for one concept: each spelling and each pattern the bundle's writing style reports. */
	styleAvoid: styleCheck("style-avoid", Style.avoid),
	/** `style-sentence-length` for one concept: each sentence, and each aside in one, over the style's limit. */
	styleSentenceLength: styleCheck("style-sentence-length", Style.sentenceLength),
	/** `style-paragraph-length` for one concept: each paragraph over the style's limit. */
	styleParagraphLength: styleCheck("style-paragraph-length", Style.paragraphLength),
	/**
	 * `hard-wrapped-paragraph` for one Markdown file, concept or not, in a bundle or outside every one: each paragraph
	 * written over several source lines that its reader sees as one, with the fix that joins them. Off by default.
	 */
	hardWrappedParagraph: Check.make({
		id: HARD_WRAPPED_CODE,
		codes: [HARD_WRAPPED_CODE],
		source: "core.lint",
		scope: "document",
		documents: "all",
		status: "implemented",
		kind: "memoized",
		reads: { markdown: Facts.Markdown },
		run: ({ file = "", values: { markdown } }) =>
			Effect.sync(() =>
				hardWrapFindings(file, markdown?.document).map((entry) =>
					found(file, HARD_WRAPPED_CODE, entry.message, entry.range, entry.fix),
				),
			),
	}),
	/**
	 * `cited-concept-missing` for one document: each code span that is the id of a concept the bundle has no file for. Reads
	 * `Facts.LinkTargets`, as `broken-links` does. Off by default.
	 */
	citedConceptMissing: conceptCheck(CITED_CONCEPT_CODE, { targets: Facts.LinkTargets }, (concept, { targets }) =>
		citedConceptFindings(concept, targets),
	),
	/**
	 * `suppression-unused` and `suppression-invalid`, the findings about a file's `okfit-disable` comments. What the
	 * comments suppressed is known only once every other check has answered, so a run gives nothing: the engine judges the
	 * comments (`Suppressions.apply`) when it puts a report together, and gives these codes there. Declaring them here
	 * lists them, sets their levels as any check's, and reruns this when a file's comments change.
	 */
	suppressions: Check.make({
		id: "suppressions",
		codes: ["suppression-unused", "suppression-invalid"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { suppressions: Facts.Suppressions },
		run: () => Effect.succeed([]),
	}),
	/**
	 * The `markdown/<alias>` codes for one Markdown file, concept or not: markdownlint's rules, as
	 * `@effected/markdown-lint` ports them, each under its settings at the file. A rule whose code is `off` there does not
	 * run. markdownlint's inline comments hold (`<!-- markdownlint-disable-next-line -->`), but none switches on a rule that
	 * is `off`; no markdownlint config file is read. The last code, `markdown/no-invisible-characters`, is okfit's own rule: it
	 * reads the whole file and markdownlint's comments do not reach it. A file the kit cannot parse yields nothing here: the load reports it.
	 */
	markdown: Check.make({
		id: "markdown",
		codes: MARKDOWN_CODES,
		source: "markdown",
		scope: "document",
		documents: "all",
		status: "implemented",
		kind: "memoized",
		reads: { markdown: Facts.Markdown, settings: Facts.MarkdownSettings },
		run: ({ file = "", values: { markdown, settings }, off }) =>
			Effect.sync(() =>
				markdownFindings(file, markdown, settings, off ?? NONE_OFF).map((entry) =>
					found(file, entry.code, entry.message, entry.range, entry.fix),
				),
			),
	}),
};
