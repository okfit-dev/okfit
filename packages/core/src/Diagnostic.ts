import type { MarkdownDocument } from "@effected/markdown";
import type { SourceIndex } from "@effected/source";
import { LineIndex } from "@effected/source";
import { Option, Schema } from "effect";
import type { CodeSource } from "./CoreCode.js";
import { MarkdownCode, coreNamespaceOf } from "./CoreCode.js";
import { DiagnosticFix } from "./DiagnosticFix.js";
import { findFrontmatterKeySpan, frontmatterPathSpan } from "./internal/yamlPathSpan.js";
import { ProfileCode } from "./ProfileCode.js";

/** @public */
export const DiagnosticSeverity = Schema.Literals(["error", "warning", "info"]);
/** @public */
export type DiagnosticSeverity = typeof DiagnosticSeverity.Type;

/** Always `"error"`, never configurable (D-33). @public */
export const ConformanceCode = Schema.Literals([
	"frontmatter-unclosed",
	"frontmatter-unparseable",
	"index-frontmatter",
	"index-malformed",
	"log-heading-invalid",
	"log-malformed",
]);
/** @public */
export type ConformanceCode = typeof ConformanceCode.Type;

/** Severity from `OkfitConfig` (D-34). @public */
export const LintCode = Schema.Literals([
	"broken-links",
	"missing-index",
	"unknown-type",
	"required-key-missing",
	"field-value-unknown",
	"require-verified-unmet",
	"verified-before-change",
	"family-invalid",
	"computation-runtime-missing",
	"footnote-source-unknown",
	"footnote-undefined",
	"log-frontmatter",
	"actor-prefix-unknown",
	"legacy-timestamp",
	"config-unknown-key",
	"config-okf-version-stale",
	"scaffold-invalid",
	"stale",
	"walk-unreadable",
	"read-changed",
	"generated-at-drift",
	"status-missing",
	"source-resource-missing",
	"generated-missing",
	"surface-unmatched",
	"verified-drift",
	"actor-email",
	"verified-actor-unknown",
	"resource-changed",
	"resource-ignored",
	"resource-untracked",
	"resource-outside-project",
	"superseded-by-orphan",
	"superseded-by-unresolved",
	"index-metadata-invalid",
	"entry-ignored",
	"value-malformed",
	"value-unknown",
	"frontmatter-missing",
	"type-missing",
	"symlink-escape",
	"non-concept-unlisted",
	"computation-missing",
	"generated-at-future",
	"reference-not-mounted",
	"reference-missing",
	"reference-undeclared",
	"reference-local-only",
	"config-misplaced-key",
	"config-local-tracked",
	"private-concept-named",
	"checkout-unsettled",
	"bundle-config-invalid",
	"profile-unloadable",
	"profile-contract-unsupported",
	"profile-code-skipped",
	"plugin-unloadable",
	"plugin-contract-unsupported",
	"plugin-not-loaded",
	"plugin-definition-clash",
	"shape-section-missing",
	"shape-section-order",
	"shape-section-content",
	"shape-section-unexpected",
	"shape-section-duplicate",
	"shape-lead-missing",
	"shape-section-words",
	"style-avoid",
	"style-sentence-length",
	"hard-wrapped-paragraph",
	"cited-concept-missing",
	"override-unmatched",
	"path-hidden-character",
	"suppression-unused",
	"suppression-invalid",
	"secret-detected",
	"markdown-rules-unloadable",
	"markdown-rules-skipped",
]);
/** @public */
export type LintCode = typeof LintCode.Type;

const LINT_CODES: ReadonlySet<string> = new Set(LintCode.literals);

/**
 * Whether `value` is a {@link (LintCode:type)}: a code with a configurable severity, as opposed to a
 * {@link (ConformanceCode:type)}, which is always an error.
 *
 * @public
 */
export const isLintCode = (value: unknown): value is LintCode => typeof value === "string" && LINT_CODES.has(value);

/**
 * Every code a diagnostic may carry: a conformance code, a lint code, a code of a family core owns
 * (`markdown/<alias>`), or a profile code (`<namespace>/<name>`). Core's bare codes stay a closed list; a family's and a
 * profile's are open.
 *
 * @public
 */
export const DiagnosticCode = Schema.Union([ConformanceCode, LintCode, MarkdownCode, ProfileCode]);
/** @public */
export type DiagnosticCode = typeof DiagnosticCode.Type;

/** The source of each bare core code. A bare code that reports under another source gets its entry here. */
const BARE_CODE_SOURCES: ReadonlyMap<string, CodeSource> = new Map<string, CodeSource>([
	...ConformanceCode.literals.map((code) => [code, "core.conformance"] as const),
	...LintCode.literals.map((code) => [code, "core.lint"] as const),
]);

/**
 * The report source of `code`, read from where the code is defined and not from its shape: a bare core code's own
 * entry, else its core-owned family's source, else `profile`. Reach it as `Profile.reportSource`.
 *
 * @internal
 */
export const codeSourceOf = (code: DiagnosticCode): CodeSource =>
	BARE_CODE_SOURCES.get(code) ?? coreNamespaceOf(code)?.source ?? "profile";

/**
 * A range inside a file's text, zero-based (D-32); the CLI renders one-based.
 * @public
 */
export class DiagnosticRange extends Schema.Class<DiagnosticRange>("DiagnosticRange")({
	offset: Schema.Number,
	length: Schema.Number,
	line: Schema.Number,
	character: Schema.Number,
}) {
	/**
	 * Builds a range from an offset over the file text; line breaks are the LSP rule (`\n`, `\r\n`, lone `\r`).
	 *
	 * @remarks
	 * Scans `text` for its line starts on every call. A caller that holds a parsed document, or that builds more than
	 * one range over one text, passes the document's index to {@link DiagnosticRange.fromDocument} or
	 * {@link DiagnosticRange.fromIndex} instead; the answers are identical.
	 *
	 * @public
	 */
	static readonly fromOffset = (text: string, offset: number, length: number): DiagnosticRange =>
		DiagnosticRange.fromIndex(LineIndex.make(text), offset, length);

	/**
	 * Builds a range from an offset over an already built line index, so many ranges over one text share one scan. It
	 * answers exactly what {@link DiagnosticRange.fromOffset} answers for the index's own text, and it takes the kit's
	 * structural `SourceIndex`, so an index from another installed copy of `@effected/source` type-checks.
	 *
	 * @public
	 */
	static readonly fromIndex = (index: SourceIndex, offset: number, length: number): DiagnosticRange => {
		const { line, character } = index.positionAt(offset);
		return DiagnosticRange.make({ offset, length, line, character });
	};

	/**
	 * Builds a range from an offset over `document.source`, through the document's own line index. A parsed document
	 * carries the index its parse built and shares it with every later call, so this is the call for a check that holds
	 * a parsed document and builds many ranges over it: no scan of the text per range. It answers exactly what
	 * {@link DiagnosticRange.fromOffset} answers over `document.source`.
	 *
	 * @public
	 */
	static readonly fromDocument = (document: MarkdownDocument, offset: number, length: number): DiagnosticRange =>
		DiagnosticRange.fromIndex(document.lineIndex, offset, length);

	/**
	 * Maps a frontmatter YAML path to the range of its own value inside `document.source`
	 * (decision 2 of the phase 4 plan): the whole frontmatter block for `path: []`, `undefined`
	 * only when the document has no frontmatter block at all, and the block again as a fallback
	 * when the leaf named by `path` cannot be found (an absent key). For a double-quoted scalar
	 * value, the returned range includes the delimiting quote characters, since the yaml kit
	 * reports a quoted scalar's offset and length inclusive of them.
	 *
	 * The public entry point for `@okfit/profiles` and `@okfit/engine`; `@okfit/core`'s own lint
	 * rules call the internal `frontmatterPathRange` (`internal/frontmatter.ts`) directly.
	 *
	 * @public
	 */
	static readonly forFrontmatterPath = (
		document: MarkdownDocument,
		path: ReadonlyArray<string | number>,
	): DiagnosticRange | undefined => {
		const node = Option.getOrUndefined(document.frontmatter);
		if (node === undefined) return undefined;
		const span = frontmatterPathSpan(document.source, node, path);
		return DiagnosticRange.fromDocument(document, span.offset, span.length);
	};

	/**
	 * Maps a frontmatter YAML path to the range of its last segment's own key inside `document.source`, or `undefined`
	 * when the document has no frontmatter block, the path does not end in a written mapping key, or the key is not
	 * there. For a caller that edits a key whose value has no text of its own (a bare `body:` or `body: !!null`, which
	 * {@link DiagnosticRange.forFrontmatterPath} reports as the whole block), so it can still find where the value goes.
	 *
	 * @public
	 */
	static readonly forFrontmatterKey = (
		document: MarkdownDocument,
		path: ReadonlyArray<string | number>,
	): DiagnosticRange | undefined => {
		const node = Option.getOrUndefined(document.frontmatter);
		const span = node === undefined ? undefined : findFrontmatterKeySpan(document.source, node, path);
		return span === undefined ? undefined : DiagnosticRange.fromDocument(document, span.offset, span.length);
	};
}

const CONFORMANCE_CODES = new Set<string>(ConformanceCode.literals);

/**
 * One conformance or lint finding (D-32).
 * @public
 */
export class Diagnostic extends Schema.Class<Diagnostic>("Diagnostic")({
	file: Schema.String,
	range: Schema.optionalKey(DiagnosticRange),
	code: DiagnosticCode,
	severity: DiagnosticSeverity,
	message: Schema.String,
	/** A change that settles the finding, when the check that made it knows one. */
	fix: Schema.optionalKey(DiagnosticFix),
}) {
	/** True when `code` is one of `ConformanceCode`'s always-error members. */
	static readonly isConformance = (diagnostic: Diagnostic): boolean => CONFORMANCE_CODES.has(diagnostic.code);
}
