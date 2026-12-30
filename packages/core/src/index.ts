/**
 * Spec-level Open Knowledge Format (OKF) support for Effect.
 *
 * @packageDocumentation
 */

export type { ActorForm } from "./Actor.js";
export { Actor, ActorPattern } from "./Actor.js";
export {
	AttestedComputation,
	ComputationAttester,
	ComputationExecutor,
	ComputationParameter,
} from "./AttestedComputation.js";
export type { BundleLoadError, BundleLoadOptions, BundleRead, BundleReadEntry, ParsedFile } from "./Bundle.js";
export {
	Bundle,
	BundleDepthExceededError,
	BundleReadError,
	BundleRootNotFoundError,
	LoadedBundle,
	LoadedConcept,
} from "./Bundle.js";
export type {
	AnyCheck,
	CheckDeclaration,
	CheckReads,
	CheckScope,
	CheckStatus,
	CheckUnavailable,
	MemoizedInput,
	OpaqueInput,
	ReadValues,
	RefreshAnswer,
	RefreshPolicy,
} from "./Check.js";
export { Check } from "./Check.js";
export type { EntryFamily } from "./Concept.js";
export { ATTESTED_COMPUTATION_TYPE, Concept, EntryPaths } from "./Concept.js";
export { ConceptId } from "./ConceptId.js";
export {
	ConfinementError,
	changedWhileRead,
	notRegularFile,
	readConfinedBytes,
	readConfinedPrefix,
	readConfinedString,
} from "./ConfinedRead.js";
export { CoreChecks } from "./CoreChecks.js";
export type { CodeSource, CoreCodeNamespace } from "./CoreCode.js";
export { CORE_CODE_NAMESPACES, MarkdownCode, coreNamespaceOf } from "./CoreCode.js";
export type { CustomMarkdownRule, CustomMarkdownRules } from "./CustomMarkdownRules.js";
export { customMarkdownCheck, readCustomMarkdownRules } from "./CustomMarkdownRules.js";
export type { LogEntry, MalformedStaleAfter, RenderIndexOptions, StaleConcept } from "./Derive.js";
export { Derive, Staleness, TrustTier } from "./Derive.js";
export {
	ConformanceCode,
	Diagnostic,
	DiagnosticCode,
	DiagnosticRange,
	DiagnosticSeverity,
	LintCode,
	codeSourceOf,
	isLintCode,
} from "./Diagnostic.js";
export { DiagnosticFix } from "./DiagnosticFix.js";
export type {
	BundleLayout,
	ConfigFileFacts,
	FactKey,
	MarkdownFile,
	OverrideSelectors,
	ReferencedConcept,
	ReferencedConcepts,
	ResolvedShapes,
	Scaffolds,
	TagRules,
	TypeRule,
	TypeRules,
} from "./Facts.js";
export { Facts, ProfileFacts, TYPE_RULE_KEYS } from "./Facts.js";
export type { KnownPlugin, UnknownLintKey } from "./FamilyConfig.js";
export { unknownFamilyKeys, unknownLintKeys, unknownMarkdownRules } from "./FamilyConfig.js";
export type {
	FileSelector,
	FileSubject,
	ResolvedSeverity,
	ScopedSeverity,
	SeverityOverride,
} from "./FileScope.js";
export { FileKind, selectsFile, severitiesOf, severityAt } from "./FileScope.js";
export { Generated } from "./Generated.js";
export {
	GENERATED_AT_TOLERANCE,
	GENERATED_AT_TOLERANCE_TEXT,
	generatedAtIsFuture,
	verificationBlockingRestamp,
} from "./GeneratedAtFuture.js";
export type {
	DocumentLink,
	FallbackRule,
	GraphEdge,
	GraphLink,
	GraphNode,
	LinkResolution,
	PathField,
} from "./Graph.js";
export { Graph, GraphNodeKind, LinkGraph, LinkTargets } from "./Graph.js";
export { IndexDocument, IndexEntry, IndexSection } from "./IndexDocument.js";
export {
	Digest,
	INTEGRITY_KEY,
	Integrity,
	IntegrityGenerated,
	IntegrityVerified,
	OKFIT_KEY_PREFIX,
	ResourceDigests,
} from "./Integrity.js";
export { replacedKeyMessages, unknownConfigKeys } from "./internal/checks/config.js";
export { hiddenPathMessages } from "./internal/checks/hiddenPaths.js";
export { unknownPathSource } from "./internal/unknownPaths.js";
export type { LintKey } from "./LintTable.js";
export {
	FamilyLintTable,
	LintConfig,
	LintNamespaceTable,
	PROFILE_MAY_DEFAULT,
	lintKeyFor,
	lintNamespaceTable,
} from "./LintTable.js";
export { LogDocument, LogGroup, LogItem } from "./LogDocument.js";
export { MarkdownFixes } from "./MarkdownFixes.js";
export type { MarkdownRule } from "./MarkdownRules.js";
export { MARKDOWN_RULES } from "./MarkdownRules.js";
export type { MarkdownSettings, MarkdownSettingsOverride, ScopedMarkdownSettings } from "./MarkdownSettings.js";
export { markdownSettingsAt } from "./MarkdownSettings.js";
export { NamespacedCode } from "./Namespace.js";
export type {
	CodeDefaults,
	ContributeConfig,
	OkfitConfigFields,
} from "./OkfitConfig.js";
export {
	Access,
	CONFIG_SCHEMA_VERSION,
	FieldDeclaration,
	LintLevel,
	LintTable,
	OkfitConfig,
	OkfitConfigFile,
	SCHEMA_DIRECTIVE,
	ScaffoldDeclaration,
	ScaffoldFrontmatterValue,
	ScaffoldOption,
	StaleAfterDuration,
	TagDeclaration,
	TypeDeclaration,
	okfitConfigDocumentFields,
	okfitConfigSchemaHost,
} from "./OkfitConfig.js";
export type { OkfVersionNumber } from "./OkfVersion.js";
export { OkfVersion } from "./OkfVersion.js";
export type {
	DiskFactsShape,
	DiskMatchOptions,
	EngineFactServices,
	FileDigest,
	FoundSecret,
	GitFactsMember,
	GitFactsShape,
	OutsideService,
	OutsideState,
	RepositoryLocation,
	SecretFactsShape,
	SecretScan,
} from "./OutsideFacts.js";
export { DiskFacts, GitFacts, SecretFacts } from "./OutsideFacts.js";
export type {
	PluginApi,
	PluginCode,
	PluginContract,
	PluginDefinition,
	PluginProblem,
	ProfileDefinition,
	ProfileDocsPreset,
	ProfileLayout,
} from "./Plugin.js";
export { Plugin } from "./Plugin.js";
export { PluginDeclaration } from "./PluginTable.js";
export type { DocumentProse, ProseSentence, SentenceName } from "./Prose.js";
export { Prose } from "./Prose.js";
export type { NamedReference } from "./Reference.js";
export { Reference } from "./Reference.js";
export { RepoIdentity } from "./RepoIdentity.js";
export type { RenderContext, RenderedConcept, ScaffoldError } from "./Scaffold.js";
export {
	Scaffold,
	ScaffoldDefinition,
	ScaffoldEncodeFailed,
	ScaffoldFileInvalid,
	ScaffoldOptionInvalid,
	ScaffoldOptionMissing,
	ScaffoldOptionUnknown,
} from "./Scaffold.js";
export type {
	PresentSection,
	ResolvedShape,
	ResolvedShapeSection,
	ShapeContentKind,
	ShapeDeclaration,
	ShapeFinding,
	ShapeFixRefusal,
	ShapeNote,
	ShapeSection,
	ShapeTable,
	ShapeUnmet,
} from "./Shape.js";
export { Shape } from "./Shape.js";
export { Source, UsageWindow } from "./Source.js";
export { DerivedStatus, Status } from "./Status.js";
export type { ResolvedStyle, StyleConfig, StyleFinding } from "./Style.js";
export { Style, StyleDeclaration, StylePhrase } from "./Style.js";
// `ResolvedStyle` of StyleBook.js is left out while Style.js exports another type of that name.
export type {
	ResolvedStyleRule,
	StyleEdgeInput,
	StyleGraph,
	StyleGraphApi,
	StyleGraphInput,
	StyleGroupEntry,
	StyleNodeInput,
	StyleProblem,
	StyleRuleEntry,
	StyleSource,
	StyleWordHit,
} from "./StyleBook.js";
export { StyleBook, StyleEdge, StyleNode } from "./StyleBook.js";
export {
	StyleCheck,
	StyleCheckData,
	StyleDefinition,
	StyleExample,
	StyleGroup,
	StyleLevel,
	StylePattern,
	StyleRule,
	StyleRuleChange,
	StyleRuleChangeData,
	StyleRuleData,
} from "./StyleRule.js";
export type {
	Suppression,
	SuppressionIssue,
	SuppressionKind,
	SuppressionRules,
	SuppressionTarget,
} from "./Suppressions.js";
export { Suppressions } from "./Suppressions.js";
export { Timestamp } from "./Timestamp.js";
export type { ValidationReport } from "./Validate.js";
export { LINT_CODE_ORDER, Validate, loadTimeLint } from "./Validate.js";
export { Verification } from "./Verification.js";

/**
 * The OKF specification version this package implements.
 *
 * @public
 */
export const OKF_SPEC_VERSION = "0.3" as const;
