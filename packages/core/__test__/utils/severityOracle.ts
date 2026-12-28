import type { OkfitConfig } from "../../src/OkfitConfig.js";

type Level = "off" | "info" | "warn" | "error";

/** `DEFAULT_LINT` as it stood at 776c2b93, copied by hand. Never edit: a new code is not an existing one. */
export const FROZEN_LEVELS: Readonly<Record<string, Level>> = {
	broken_links: "warn",
	missing_index: "warn",
	unknown_type: "error",
	required_key_missing: "error",
	field_value_unknown: "error",
	require_verified_unmet: "error",
	verified_before_change: "warn",
	family_invalid: "error",
	computation_runtime_missing: "error",
	footnote_source_unknown: "warn",
	footnote_undefined: "warn",
	log_frontmatter: "warn",
	actor_prefix_unknown: "info",
	actor_email: "warn",
	verified_actor_unknown: "warn",
	legacy_timestamp: "info",
	config_unknown_key: "warn",
	config_okf_version_stale: "warn",
	scaffold_invalid: "warn",
	stale: "info",
	walk_unreadable: "warn",
	read_changed: "warn",
	generated_at_drift: "warn",
	verified_drift: "warn",
	status_missing: "off",
	source_resource_missing: "warn",
	resource_changed: "info",
	resource_ignored: "error",
	resource_untracked: "warn",
	resource_outside_project: "info",
	superseded_by_orphan: "warn",
	superseded_by_unresolved: "warn",
	generated_missing: "warn",
	computation_missing: "warn",
	generated_at_future: "warn",
	surface_unmatched: "warn",
	index_metadata_invalid: "warn",
	entry_ignored: "warn",
	value_malformed: "warn",
	value_unknown: "warn",
	frontmatter_missing: "warn",
	type_missing: "warn",
	symlink_escape: "warn",
	non_concept_unlisted: "warn",
	reference_not_mounted: "info",
	reference_missing: "warn",
	reference_undeclared: "warn",
	reference_local_only: "info",
	config_misplaced_key: "warn",
	config_local_tracked: "warn",
	private_concept_named: "warn",
	bundle_config_invalid: "error",
	profile_unloadable: "error",
	profile_contract_unsupported: "error",
	profile_code_skipped: "info",
	plugin_unloadable: "error",
	plugin_contract_unsupported: "error",
	plugin_not_loaded: "info",
	plugin_definition_clash: "warn",
	shape_section_missing: "warn",
	shape_section_order: "info",
	shape_section_content: "warn",
	shape_section_unexpected: "info",
	shape_section_duplicate: "warn",
	shape_lead_missing: "warn",
	shape_section_words: "warn",
};

const shown = (level: Level) => (level === "warn" ? "warning" : level);

/** `severityFor` as it stood at 776c2b93, written out again so that the source can change under it. */
export const oracleSeverity = (
	config: OkfitConfig,
	code: string,
	declared: Readonly<Record<string, { readonly default: Level }>> = {},
): string => {
	const lint = (config.lint ?? {}) as Readonly<Record<string, unknown>>;
	const slash = code.indexOf("/");
	if (slash === -1) {
		const key = code.replaceAll("-", "_");
		if (code === "unknown-type" && Object.keys(config.types ?? {}).length === 0) return "off";
		return shown((lint[key] as Level | undefined) ?? (FROZEN_LEVELS[key] as Level));
	}
	const local = code.slice(slash + 1);
	const table = Object.hasOwn(lint, code.slice(0, slash)) ? lint[code.slice(0, slash)] : undefined;
	const key = local.replaceAll("-", "_");
	const set =
		table !== undefined && Object.hasOwn(table as object, key) ? (table as Record<string, Level>)[key] : undefined;
	return shown(set ?? (Object.hasOwn(declared, local) ? declared[local]?.default : undefined) ?? "error");
};
