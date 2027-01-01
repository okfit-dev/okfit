import { assert, describe, it } from "@effect/vitest";
import * as Barrel from "../src/index.js";

describe("@okfit/mcp barrel", () => {
	it("exports the server, its version, and the schemas of what its tools take and answer", () => {
		const names = Object.keys(Barrel).sort();
		const isSchema = (name: string) =>
			/(?:Params|Success|Found)$/.test(name) && name !== "ConceptNotFound" && name !== "StyleNameNotFound";
		assert.deepStrictEqual(
			names.filter((name) => !isSchema(name)),
			[
				"ConceptNotFound",
				"ConceptSummary",
				"DocsPreset",
				"DocsPresetSurface",
				"LINT_TEXT_FINDINGS",
				"LINT_TEXT_LIMIT",
				"LINT_TEXT_PATH_LIMIT",
				"ListedBundle",
				"MCP_VERSION",
				"McpToolError",
				"Neighbor",
				"Remediation",
				"SecretsAnswer",
				"ServerLayer",
				"StyleNameNotFound",
				"VocabularyPart",
				"VocabularyType",
			],
		);
		assert.deepStrictEqual(names.filter(isSchema), [
			"ApplyGeneratedStampsFound",
			"ApplyGeneratedStampsParams",
			"ApplyGeneratedStampsSuccess",
			"ApplyLintFixesFound",
			"ApplyLintFixesParams",
			"ApplyLintFixesSuccess",
			"ApplyMigrationFixesParams",
			"ApplyMigrationFixesSuccess",
			"ConceptNeighborsFound",
			"ConceptNeighborsSuccess",
			"DescribeVocabularyFound",
			"DescribeVocabularyParams",
			"DescribeVocabularySuccess",
			"FindStyleRulesFound",
			"FindStyleRulesParams",
			"FindStyleRulesSuccess",
			"GetConceptFound",
			"GetConceptParams",
			"GetConceptSuccess",
			"LintTextFound",
			"LintTextParams",
			"LintTextSuccess",
			"ListBundlesSuccess",
			"ListConceptsFound",
			"ListConceptsParams",
			"ListConceptsSuccess",
			"StaleReportFound",
			"StaleReportParams",
			"StaleReportSuccess",
			"ValidateBundleParams",
		]);
	});
});
