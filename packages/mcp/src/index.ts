/**
 * Model Context Protocol server for okfit: twelve tools (nine read-only, one that
 * writes the safe migration fixes, one that writes the safe lint fixes, one that
 * refreshes `generated` stamps) and the
 * bundle index plus one resource per concept, over an OKF bundle, spoken
 * over stdio. This barrel holds the server as one layer, for an embedder, and
 * the schemas of what its tools take and answer, for a client.
 *
 * @packageDocumentation
 */

export { McpToolError, Remediation } from "./errors.js";
export { ConceptSummary } from "./schema/ConceptSummary.js";
export {
	ApplyGeneratedStampsFound,
	ApplyGeneratedStampsParams,
	ApplyGeneratedStampsSuccess,
	ApplyLintFixesFound,
	ApplyLintFixesParams,
	ApplyLintFixesSuccess,
	ApplyMigrationFixesParams,
	ApplyMigrationFixesSuccess,
	ConceptNeighborsFound,
	ConceptNeighborsSuccess,
	ConceptNotFound,
	DescribeVocabularyFound,
	DescribeVocabularyParams,
	DescribeVocabularySuccess,
	DocsPreset,
	DocsPresetSurface,
	FindStyleRulesFound,
	FindStyleRulesParams,
	FindStyleRulesSuccess,
	GetConceptFound,
	GetConceptParams,
	GetConceptSuccess,
	LINT_TEXT_FINDINGS,
	LINT_TEXT_LIMIT,
	LINT_TEXT_PATH_LIMIT,
	LintTextFound,
	LintTextParams,
	LintTextSuccess,
	ListBundlesSuccess,
	ListConceptsFound,
	ListConceptsParams,
	ListConceptsSuccess,
	ListedBundle,
	Neighbor,
	SecretsAnswer,
	StaleReportFound,
	StaleReportParams,
	StaleReportSuccess,
	StyleNameNotFound,
	ValidateBundleParams,
	VocabularyPart,
	VocabularyType,
} from "./schema/tools.js";
export type { PlatformServices, ServerOptions } from "./server.js";
export { ServerLayer } from "./server.js";
export { MCP_VERSION } from "./version.js";
