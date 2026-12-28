import { assert, describe, it } from "@effect/vitest";
import { StoreDocument } from "@effected/schemastore";
import { Result, Schema, SchemaAST } from "effect";
import { CORE_CODE_NAMESPACES } from "../src/CoreCode.js";
import { LintTable } from "../src/LintTable.js";
import {
	CONFIG_SCHEMA_VERSION,
	SCHEMA_DIRECTIVE,
	okfitConfigDocumentFields,
	okfitConfigSchemaHost,
} from "../src/OkfitConfig.js";

describe("CONFIG_SCHEMA_VERSION", () => {
	it("is a major.minor version, no patch segment (okfit #137)", () => {
		assert.match(CONFIG_SCHEMA_VERSION, /^\d+\.\d+$/);
	});
});

describe("okfitConfigSchemaHost", () => {
	it("derives its version segment from CONFIG_SCHEMA_VERSION, so the two can never diverge (okfit #137)", () => {
		assert.include(okfitConfigSchemaHost.$id, `/${CONFIG_SCHEMA_VERSION}/`);
	});
});

describe("SCHEMA_DIRECTIVE", () => {
	it("is the #:schema line for okfitConfigSchemaHost's $id, plus the blank line Tombi requires", () => {
		assert.strictEqual(SCHEMA_DIRECTIVE, `#:schema ${okfitConfigSchemaHost.$id}\n\n`);
	});
});

// Since effect@4.0.0-rc.113 (#8147) `toJsonSchemaDocument` leaves structs
// open by default; `onExcessProperty: "error"` is what closes the declared
// tables (C-16). `@effected/schemastore` closes generated objects by
// default, so `lib/configs/schemastore.config.ts` no longer passes this
// option explicitly — it is reproduced here only to exercise core's own
// `toJsonSchemaDocument` default directly.
const document = () =>
	Schema.toJsonSchemaDocument(okfitConfigDocumentFields, { onExcessProperty: "error" }).schema as Record<
		string,
		unknown
	>;
const properties = () => document().properties as Record<string, Record<string, unknown>>;

describe("okfitConfigDocumentFields", () => {
	it("drops extensions and keeps every other top-level key", () => {
		assert.deepStrictEqual(Object.keys(properties()).sort(), [
			"actors",
			"bundle",
			"bundle_set",
			"bundles",
			"checkouts",
			"concepts",
			"contribute",
			"lifecycle",
			"lint",
			"load_plugins",
			"markdown",
			"okf_version",
			"overrides",
			"plugins",
			"profiles",
			"references",
			"repo",
			"settle",
			"styles",
			"submit",
			"tags",
			"types",
		]);
	});

	it("says how the globs of an override are written", () => {
		const said = JSON.stringify(properties().overrides);
		assert.include(said, "a segment that starts with a dot");
		assert.include(said, "`.okf/**`");
		assert.include(said, "no leading `./` and no trailing `/`");
	});

	it("describes config_unknown_key and overrides as they behave", () => {
		// Descriptions editors show, so they say what the check reports and which override wins.
		const unknown = LintTable.fields.config_unknown_key.ast;
		const said = SchemaAST.resolveDescription(unknown) ?? "";
		assert.notInclude(said, "a top-level key the schema does not recognize");
		assert.include(said, "at the top level or inside a table");
		assert.include(said, "sets nothing");
		const overrides = properties().overrides.description as string;
		assert.include(overrides, "`[lint.markdown] default`");
		assert.include(overrides, "even one that an earlier override or the base table names");
	});

	it("keeps title and description on the checked name and repo strings", () => {
		const props = properties();
		const described = (node: Record<string, unknown> | undefined, label: string) => {
			assert.isString(node?.title, `${label} title`);
			assert.isString(node?.description, `${label} description`);
		};
		described(props.repo, "repo");
		const bundleProps = props.bundle?.properties as Record<string, Record<string, unknown>>;
		described(bundleProps.name, "bundle.name");
		assert.isString(bundleProps.name?.pattern);
		const entryProps = (key: string): Record<string, Record<string, unknown>> => {
			const extra = props[key]?.additionalProperties as Record<string, unknown>;
			return extra.properties as Record<string, Record<string, unknown>>;
		};
		const entry = (key: string) => entryProps(key).repo;
		described(entry("checkouts"), "checkouts.*.repo");
		described(entry("references"), "references.*.repo");
		described(entryProps("references").path, "references.*.path");
		for (const key of ["bundles", "checkouts", "references"]) {
			const names = props[key]?.propertyNames as Record<string, unknown>;
			described(names, `${key} propertyNames`);
			assert.isString(names.pattern);
		}
		const selected = entryProps("checkouts").bundles?.items as Record<string, unknown>;
		described(selected, "checkouts.*.bundles items");
	});

	it("leaves the root open and every declared table closed", () => {
		const root = document();
		assert.strictEqual(root.additionalProperties, undefined);
		assert.strictEqual(root.required, undefined);
		assert.deepStrictEqual(root.allOf, [{ type: "object", additionalProperties: {} }]);
		for (const key of ["bundle", "concepts", "lifecycle", "actors", "submit", "settle", "lint", "markdown"]) {
			assert.strictEqual(properties()[key]?.additionalProperties, false, key);
		}
		const settleProps = properties().settle?.properties as Record<string, Record<string, unknown>>;
		assert.deepStrictEqual(Object.keys(settleProps), ["sign_in_background"]);
		assert.strictEqual(settleProps.sign_in_background?.type, "boolean");
		// J-12: no annotation carries an `identifier`, so nothing is hoisted.
		assert.strictEqual(root.$defs, undefined);
		assert.strictEqual(root.definitions, undefined);
	});

	// `[lint]` is a `StructWithAdditional` (see LintTable.ts): the core keys are `properties` and every other key is a
	// `[lint.<namespace>]` table, written as `additionalProperties`. The published document is the one the effected tool
	// builds (`StoreDocument`); core's own generator spells the same rule as a `patternProperties` key that no core key
	// matches, which is why this reads the published form.
	describe("[lint], as published", () => {
		const publishedProperties = () => {
			const built = StoreDocument.fromSchemaResult(okfitConfigDocumentFields, { $id: okfitConfigSchemaHost.$id });
			assert.isTrue(Result.isSuccess(built));
			return Result.getOrThrow(built).toJson().properties as Record<string, Record<string, unknown>>;
		};
		const published = () => publishedProperties().lint as Record<string, unknown>;

		it("is one object: core keys under properties, every other key a namespace table, no pattern", () => {
			const lint = published();
			assert.strictEqual(lint.type, "object");
			assert.deepStrictEqual(Object.keys(lint.properties as object), [...Object.keys(LintTable.fields), "markdown"]);
			assert.isUndefined(lint.allOf);
			assert.isUndefined(lint.patternProperties);
			const table = lint.additionalProperties as Record<string, unknown>;
			assert.strictEqual(table.type, "object");
			const levels = table.additionalProperties as Record<string, unknown>;
			assert.strictEqual(levels.type, "string");
			assert.deepStrictEqual(levels.enum, ["off", "info", "warn", "error"]);
		});

		it("offers a family's `default`, and takes a level under any other key of its table", () => {
			const lint = published().properties as Record<string, Record<string, unknown>>;
			const family = lint.markdown as Record<string, unknown>;
			const level = (family.properties as Record<string, Record<string, unknown>>).default;
			assert.deepStrictEqual(level?.enum, ["off", "info", "warn", "error"]);
			assert.isString(level?.description);
			const other = family.additionalProperties as Record<string, unknown>;
			assert.deepStrictEqual(other.enum, ["off", "info", "warn", "error"]);
		});

		it("declares every family core owns, in [lint] and in an override's", () => {
			const override = publishedProperties().overrides?.additionalProperties as Record<string, unknown>;
			const { lint } = override.properties as Record<string, Record<string, unknown>>;
			for (const { name } of CORE_CODE_NAMESPACES) {
				assert.property(published().properties, name);
				assert.property(lint?.properties, name);
			}
		});
	});

	it("carries the root title and a description ending in the docs URL", () => {
		const root = document();
		assert.strictEqual(root.title, "okfit config");
		assert.isTrue(String(root.description).endsWith("\nhttps://github.com/spencerbeggs/okfit#configuration"));
	});

	it("promises no fix for a shape finding, which no front end offers yet (#715)", () => {
		// Only the shape keys: another lint or type property may describe a fix that exists.
		const lint = Object.entries(properties().lint?.properties as object).filter(([key]) => key.startsWith("shape_"));
		const type = properties().types?.additionalProperties as Record<string, Record<string, unknown>>;
		const text = JSON.stringify({ lint, shape: type.properties?.shape });
		assert.include(text, "has no heading for it", "control: the shape severities are in the text");
		assert.include(text, "The heading text", "control: the shape table is in the text");
		assert.notMatch(text, /\bfix(es)?\b/i);
	});

	it("carries titles, descriptions, defaults and examples on the scalar fields", () => {
		const okfVersion = properties().okf_version;
		assert.strictEqual(okfVersion?.title, "OKF spec version");
		assert.strictEqual(
			okfVersion?.description,
			"The okf_version okfit writes into a bundle-root index.md that declares none (okfit init, okfit sync). The bundle's own declaration decides how it is read. When the root index.md declares a different version, the lint config-okf-version-stale reports this value as stale.",
		);
		assert.isFalse(Object.hasOwn(okfVersion ?? {}, "default"));
		assert.deepStrictEqual(okfVersion?.examples, ["0.3"]);
	});

	it("annotates lifecycle.default_stale_after through the encoded side", () => {
		const lifecycle = properties().lifecycle?.properties as Record<string, Record<string, unknown>>;
		const stale = lifecycle.default_stale_after;
		assert.strictEqual(stale?.title, "Stale-after duration");
		assert.strictEqual(stale?.default, "90d");
		assert.deepStrictEqual(stale?.examples, ["90d", "2w", "12h"]);
		// I4: a `pattern` an editor can enforce, built from the same regexes
		// `parseStaleAfter` decodes with.
		assert.strictEqual(
			stale?.pattern,
			"^(?:\\d+[hdw]|\\d+(?:\\.\\d+)?\\s+(?:nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?))$",
		);
	});

	it("gives each lint key its own rendered code as the title", () => {
		const lint = properties().lint?.properties as Record<string, Record<string, unknown>>;
		assert.deepStrictEqual(
			Object.entries(lint).map(([key, value]) => [key, value.title]),
			[
				["broken_links", "broken-links"],
				["missing_index", "missing-index"],
				["unknown_type", "unknown-type"],
				["required_key_missing", "required-key-missing"],
				["field_value_unknown", "field-value-unknown"],
				["require_verified_unmet", "require-verified-unmet"],
				["verified_before_change", "verified-before-change"],
				["family_invalid", "family-invalid"],
				["computation_runtime_missing", "computation-runtime-missing"],
				["footnote_source_unknown", "footnote-source-unknown"],
				["footnote_undefined", "footnote-undefined"],
				["log_frontmatter", "log-frontmatter"],
				["actor_prefix_unknown", "actor-prefix-unknown"],
				["actor_email", "actor-email"],
				["verified_actor_unknown", "verified-actor-unknown"],
				["legacy_timestamp", "legacy-timestamp"],
				["config_unknown_key", "config-unknown-key"],
				["config_okf_version_stale", "config-okf-version-stale"],
				["scaffold_invalid", "scaffold-invalid"],
				["stale", "stale"],
				["walk_unreadable", "walk-unreadable"],
				["read_changed", "read-changed"],
				["frontmatter_missing", "frontmatter-missing"],
				["type_missing", "type-missing"],
				["symlink_escape", "symlink-escape"],
				["generated_at_drift", "generated-at-drift"],
				["verified_drift", "verified-drift"],
				["status_missing", "status-missing"],
				["source_resource_missing", "source-resource-missing"],
				["resource_changed", "resource-changed"],
				["resource_ignored", "resource-ignored"],
				["resource_untracked", "resource-untracked"],
				["resource_outside_project", "resource-outside-project"],
				["superseded_by_orphan", "superseded-by-orphan"],
				["superseded_by_unresolved", "superseded-by-unresolved"],
				["generated_missing", "generated-missing"],
				["computation_missing", "computation-missing"],
				["generated_at_future", "generated-at-future"],
				["reference_not_mounted", "reference-not-mounted"],
				["reference_missing", "reference-missing"],
				["reference_undeclared", "reference-undeclared"],
				["reference_local_only", "reference-local-only"],
				["config_misplaced_key", "config-misplaced-key"],
				["config_local_tracked", "config-local-tracked"],
				["private_concept_named", "private-concept-named"],
				["checkout_unsettled", "checkout-unsettled"],
				["bundle_config_invalid", "bundle-config-invalid"],
				["profile_unloadable", "profile-unloadable"],
				["profile_contract_unsupported", "profile-contract-unsupported"],
				["profile_code_skipped", "profile-code-skipped"],
				["plugin_unloadable", "plugin-unloadable"],
				["plugin_contract_unsupported", "plugin-contract-unsupported"],
				["plugin_not_loaded", "plugin-not-loaded"],
				["plugin_definition_clash", "plugin-definition-clash"],
				["surface_unmatched", "surface-unmatched"],
				["index_metadata_invalid", "index-metadata-invalid"],
				["entry_ignored", "entry-ignored"],
				["value_malformed", "value-malformed"],
				["value_unknown", "value-unknown"],
				["non_concept_unlisted", "non-concept-unlisted"],
				["shape_section_missing", "shape-section-missing"],
				["shape_section_order", "shape-section-order"],
				["shape_section_content", "shape-section-content"],
				["shape_section_unexpected", "shape-section-unexpected"],
				["shape_section_duplicate", "shape-section-duplicate"],
				["shape_lead_missing", "shape-lead-missing"],
				["shape_section_words", "shape-section-words"],
				["style_avoid", "style-avoid"],
				["style_sentence_length", "style-sentence-length"],
				["hard_wrapped_paragraph", "hard-wrapped-paragraph"],
				["cited_concept_missing", "cited-concept-missing"],
				["override_unmatched", "override-unmatched"],
				["path_hidden_character", "path-hidden-character"],
				["suppression_unused", "suppression-unused"],
				["suppression_invalid", "suppression-invalid"],
				["secret_detected", "secret-detected"],
				["markdown_rules_unloadable", "markdown-rules-unloadable"],
				["markdown_rules_skipped", "markdown-rules-skipped"],
				["markdown", "Markdown rule severities"],
			],
		);
		assert.strictEqual(
			lint.generated_at_future?.description,
			'A concept\'s generated.at is more than 5 minutes later than now, so no verification can count yet (OKF 0.3 §5.3) and okfit verify refuses it; run okfit sync, which re-stamps it to now (commit any edits to it first). Default "warn".',
		);
		assert.strictEqual(
			lint.broken_links?.description,
			'A link in a concept\'s body or a path field in its frontmatter does not resolve, or names a #heading its target concept does not have. Default "warn".',
		);
	});

	it("documents the {{ escape and the file rules on the scaffold's body and file", () => {
		const types = properties().types?.additionalProperties as Record<string, unknown>;
		const scaffold = (types.properties as Record<string, Record<string, unknown>>).scaffold;
		const scaffoldProps = scaffold?.properties as Record<string, Record<string, unknown>>;
		assert.include(String(scaffoldProps.body?.description), "`{{title}}` is `{title}}`");
		assert.include(String(scaffoldProps.file?.description), "`{{title}}` is `{title}}`");
		assert.include(String(scaffoldProps.file?.description), "Windows device name");
		assert.include(String(scaffoldProps.file?.description), "in any letter case");
	});

	it("keeps Actor's pattern and examples wherever an actor appears", () => {
		const actors = properties().actors?.properties as Record<string, Record<string, unknown>>;
		const agent = actors.agent;
		assert.strictEqual(agent?.title, "Agent actor");
		assert.deepStrictEqual(agent?.examples, ["okfit/claude-code", "human:spencer", "process:ci"]);
		assert.isTrue(String(agent?.pattern).includes("A-Za-z0-9_-"));
		const humans = actors.humans?.items as Record<string, unknown>;
		assert.strictEqual(humans.title, "Actor or actor glob");
	});

	it("is not re-exported as okfitConfigFields, which stays out of the barrel", async () => {
		const barrel = (await import("../src/index.js")) as Record<string, unknown>;
		assert.isDefined(barrel.okfitConfigDocumentFields);
		assert.isUndefined(barrel.okfitConfigFields);
	});
});
