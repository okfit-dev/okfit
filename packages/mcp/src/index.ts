/**
 * Model Context Protocol server for okfit: ten tools (eight read-only, one that
 * writes the safe migration fixes, one that writes the safe lint fixes) and the
 * bundle index plus one resource per concept, over an OKF bundle, spoken
 * over stdio.
 *
 * @packageDocumentation
 */

export { McpToolError, Remediation } from "./errors.js";
export { ConceptRegistry, conceptRegistryLayer } from "./internal/conceptRegistry.js";
export { BundlesResource } from "./resources/bundlesResource.js";
export { ConceptResources } from "./resources/conceptResource.js";
export { IndexResource } from "./resources/indexResource.js";
export { ConceptSummary, toConceptSummary } from "./schema/ConceptSummary.js";
export {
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
	ValidateBundleParams,
} from "./schema/tools.js";
export type { PlatformServices, ServerOptions } from "./server.js";
export { SERVER_INSTRUCTIONS, ServerLayer } from "./server.js";
export type { ToolServices } from "./toolkit.js";
export { OkfitToolkit, ToolsLayer } from "./toolkit.js";
export { applyLintFixesTool, handleApplyLintFixes } from "./tools/applyLintFixes.js";
export { applyMigrationFixesTool, handleApplyMigrationFixes } from "./tools/applyMigrationFixes.js";
export { handleListBundles, listBundles } from "./tools/listBundles.js";
export { MCP_VERSION } from "./version.js";
