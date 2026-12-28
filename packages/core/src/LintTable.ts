import { StructWithAdditional } from "@effected/schemastore";
import { Schema } from "effect";
import { GENERATED_AT_TOLERANCE_TEXT } from "./GeneratedAtFuture.js";
import { INTEGRITY_KEY } from "./Integrity.js";
import { keysAreVisible } from "./internal/hiddenNames.js";
import { unsafePathProblem } from "./internal/unsafeText.js";

/**
 * Severity a lint rule is configured to. `"info"` extends spec 4.2's
 * `off | warn | error` so the D-34 `info` defaults are expressible.
 *
 * @public
 */
export const LintLevel = Schema.Literals(["off", "info", "warn", "error"]).annotate({
	title: "Lint severity",
	description: "off — never reported; info, warn, error — the diagnostic's rendered severity.",
	"x-taplo": {
		docs: {
			enumValues: ["Never reported.", "Reported as information.", "Reported as a warning.", "Reported as an error."],
		},
	},
});

/**
 * The type of `LintLevel`.
 * @public
 */
export type LintLevel = typeof LintLevel.Type;

/**
 * The `[lint]` table: one optional `LintLevel` per lint code, snake_case (D-34).
 * @public
 */
export const LintTable = Schema.Struct({
	broken_links: Schema.optionalKey(
		LintLevel.annotate({
			title: "broken-links",
			description:
				'A link in a concept\'s body or a path field in its frontmatter does not resolve, or names a #heading its target concept does not have. Default "warn".',
			default: "warn",
		}),
	),
	missing_index: Schema.optionalKey(
		LintLevel.annotate({
			title: "missing-index",
			description:
				'A concept-holding directory has no index.md file in the bundle (an index.md that exists but fails to load is reported by its own error instead). Default "warn".',
			default: "warn",
		}),
	),
	unknown_type: Schema.optionalKey(
		LintLevel.annotate({
			title: "unknown-type",
			description:
				"A concept's type is not one of the config's declared [types.<Name>]. Default \"error\", off when no types are declared.",
			default: "error",
		}),
	),
	required_key_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "required-key-missing",
			description: 'A concept is missing a frontmatter key its type or concepts.required requires. Default "error".',
			default: "error",
		}),
	),
	field_value_unknown: Schema.optionalKey(
		LintLevel.annotate({
			title: "field-value-unknown",
			description: 'A frontmatter field\'s value is not one of its declared values. Default "error".',
			default: "error",
		}),
	),
	require_verified_unmet: Schema.optionalKey(
		LintLevel.annotate({
			title: "require-verified-unmet",
			description:
				'A concept whose type sets require_verified = true carries no verified entry and is not a draft. Default "error".',
			default: "error",
		}),
	),
	verified_before_change: Schema.optionalKey(
		LintLevel.annotate({
			title: "verified-before-change",
			description:
				'A concept has verification events, but the ones at or after generated.at give a lower trust tier than all of them would: the content changed after it was verified (OKF 0.3 §5.3, "verified before the last change"). Draft, deprecated and unknown-status concepts are exempt. Default "warn".',
			default: "warn",
		}),
	),
	family_invalid: Schema.optionalKey(
		LintLevel.annotate({
			title: "family-invalid",
			description: `okfit's own ${INTEGRITY_KEY} family does not match its shape. Default "error".`,
			default: "error",
		}),
	),
	computation_runtime_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "computation-runtime-missing",
			description: 'A referenced computation\'s runtime is not available. Default "error".',
			default: "error",
		}),
	),
	footnote_source_unknown: Schema.optionalKey(
		LintLevel.annotate({
			title: "footnote-source-unknown",
			description: 'A footnote\'s source does not resolve. Default "warn".',
			default: "warn",
		}),
	),
	footnote_undefined: Schema.optionalKey(
		LintLevel.annotate({
			title: "footnote-undefined",
			description: 'A footnote reference has no matching definition line in the body. Default "warn".',
			default: "warn",
		}),
	),
	log_frontmatter: Schema.optionalKey(
		LintLevel.annotate({
			title: "log-frontmatter",
			description: 'log.md carries frontmatter, which the spec reserves against. Default "warn".',
			default: "warn",
		}),
	),
	actor_prefix_unknown: Schema.optionalKey(
		LintLevel.annotate({
			title: "actor-prefix-unknown",
			description:
				'An actor in generated.by, verified[].by or sources[].author uses a scheme other than human, team, process or a producer shape; it is accepted and read as non-human. Default "info".',
			default: "info",
		}),
	),
	actor_email: Schema.optionalKey(
		LintLevel.annotate({
			title: "actor-email",
			description: `An actor in generated.by, verified[].by, ${INTEGRITY_KEY}.verified.by or [actors].humans contains "@", so an email address or domain is stored in the bundle or its config. Use a human:<id> without the domain. Default "warn".`,
			default: "warn",
		}),
	),
	verified_actor_unknown: Schema.optionalKey(
		LintLevel.annotate({
			title: "verified-actor-unknown",
			description: `A human verified[].by or ${INTEGRITY_KEY}.verified.by matches no entry of a non-empty [actors].humans. Silent when the list is empty. Default "warn".`,
			default: "warn",
		}),
	),
	legacy_timestamp: Schema.optionalKey(
		LintLevel.annotate({
			title: "legacy-timestamp",
			description: 'A concept uses the legacy timestamp field instead of generated.at. Default "info".',
			default: "info",
		}),
	),
	config_unknown_key: Schema.optionalKey(
		LintLevel.annotate({
			title: "config-unknown-key",
			description:
				'The config file holds a key okfit ignores: one it does not know, at the top level or inside a table, or a [lint.<namespace>] table or key that sets nothing under the bundle\'s profile. Default "warn".',
			default: "warn",
		}),
	),
	config_okf_version_stale: Schema.optionalKey(
		LintLevel.annotate({
			title: "config-okf-version-stale",
			description:
				'The config sets okf_version and the bundle-root index.md declares a different one; the index decides how the bundle reads, so the config value is stale. Default "warn".',
			default: "warn",
		}),
	),
	scaffold_invalid: Schema.optionalKey(
		LintLevel.annotate({
			title: "scaffold-invalid",
			description:
				'A type\'s scaffold cannot be built: a template or an option names an option the scaffold does not take, so okfit new cannot make that type. Default "warn".',
			default: "warn",
		}),
	),
	stale: Schema.optionalKey(
		LintLevel.annotate({
			title: "stale",
			description: 'A concept is past its stale_after instant. Default "info".',
			default: "info",
		}),
	),
	walk_unreadable: Schema.optionalKey(
		LintLevel.annotate({
			title: "walk-unreadable",
			description:
				'A directory in the bundle could not be read while walking, or a .md file is not a regular file (a FIFO, a socket or a device), so it was left out. Default "warn".',
			default: "warn",
		}),
	),
	read_changed: Schema.optionalKey(
		LintLevel.annotate({
			title: "read-changed",
			description:
				'A file in the bundle was replaced while it was being read, so it was left out of this load; reading again may succeed. Output derived from the changed file is held back: its own stamp, and the indexes and log that would list it. Default "warn".',
			default: "warn",
		}),
	),
	frontmatter_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "frontmatter-missing",
			description:
				'A .md file other than index.md or log.md has no frontmatter, so it is not a concept and is skipped (OKF 0.3 §3.2). Default "warn".',
			default: "warn",
		}),
	),
	type_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "type-missing",
			description:
				'A .md file\'s frontmatter has no non-empty string type, so it is not a concept and is skipped (OKF 0.3 §3.2). Default "warn".',
			default: "warn",
		}),
	),
	symlink_escape: Schema.optionalKey(
		LintLevel.annotate({
			title: "symlink-escape",
			description:
				'A file or directory in the bundle is a symbolic link whose target lies outside the bundle root or cannot be resolved (a missing target, a link loop, an unreadable target); it is not read, nothing under it is walked, and it is not part of the bundle. Pruned directory names such as node_modules are not checked, and hidden ones only when hidden files are included (OKF 0.3 §3.2). Default "warn".',
			default: "warn",
		}),
	),
	generated_at_drift: Schema.optionalKey(
		LintLevel.annotate({
			title: "generated-at-drift",
			description:
				'A committed concept\'s generated.at is missing or does not match its last body-changing commit, and is not otherwise authoritative (issue #19: a stamp recorded during the unchanged-body run survives a squash/rebase merge). Default "warn".',
			default: "warn",
		}),
	),
	verified_drift: Schema.optionalKey(
		LintLevel.annotate({
			title: "verified-drift",
			description: `A concept's latest human verification no longer covers its current content: the body or authored frontmatter changed since, the binding (${INTEGRITY_KEY}.verified) is missing, a later human entry is unbound, or the bound verifier is not in a non-empty [actors].humans. Draft and deprecated concepts are exempt, since okfit verify refuses them. A signal to re-verify, not a gate. Default "warn".`,
			default: "warn",
		}),
	),
	status_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "status-missing",
			description:
				'A concept carries neither status nor verified, so it silently reads as stable (issue #110). Off by default because the spec reads an absent status as stable; the software-project profile raises it to "warn".',
			default: "off",
		}),
	),
	source_resource_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "source-resource-missing",
			description:
				'A resource or sources[].resource path resolves neither in the bundle nor on disk relative to the concept (issue #106). Default "warn".',
			default: "warn",
		}),
	),
	resource_changed: Schema.optionalKey(
		LintLevel.annotate({
			title: "resource-changed",
			description: `A file that a resource or sources[].resource names is no longer what it was when a human last verified the concept: its digest differs from the one under ${INTEGRITY_KEY}.verified.resources. Reported only while that verification still covers the concept's own content, and never for a file okfit could not read. A signal to read the file again, not drift. Default "info".`,
			default: "info",
		}),
	),
	resource_ignored: Schema.optionalKey(
		LintLevel.annotate({
			title: "resource-ignored",
			description:
				'A resource or sources[].resource path names a file that exists locally but is gitignored, so every other checkout sees it missing (issue #279). Skipped outside a git repository and under --skip-provenance. Default "error".',
			default: "error",
		}),
	),
	resource_untracked: Schema.optionalKey(
		LintLevel.annotate({
			title: "resource-untracked",
			description:
				'A resource or sources[].resource path names a file that exists locally but git does not track yet; not raised once the file is staged (issue #279). Skipped outside a git repository and under --skip-provenance. Default "warn".',
			default: "warn",
		}),
	),
	resource_outside_project: Schema.optionalKey(
		LintLevel.annotate({
			title: "resource-outside-project",
			description:
				'A resource value resolves outside the project root, directly or through a symlink, so okfit never reads, stats or asks git about the target (okfit\'s repository check, not OKF). Default "info".',
			default: "info",
		}),
	),
	superseded_by_orphan: Schema.optionalKey(
		LintLevel.annotate({
			title: "superseded-by-orphan",
			description:
				'A concept carries superseded_by but its status is not deprecated; superseded_by has a meaning only with status: deprecated (OKF 0.3 §5.4). Default "warn".',
			default: "warn",
		}),
	),
	superseded_by_unresolved: Schema.optionalKey(
		LintLevel.annotate({
			title: "superseded-by-unresolved",
			description:
				'A deprecated concept\'s superseded_by resolves to an asset, an external value or the concept itself rather than a replacement concept (OKF 0.3 §5.4). A missing target is reported by broken-links. Default "warn".',
			default: "warn",
		}),
	),
	generated_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "generated-missing",
			description:
				'A concept has no readable generated block (none, one written without a readable generated.by, or only a legacy timestamp) while actors.agent is configured; okfit sync creates one that is unwritten or a plain null, and the others need a hand edit (issue #73). Default "warn"; silent when actors.agent is unset.',
			default: "warn",
		}),
	),
	computation_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "computation-missing",
			description:
				'An Attested Computation has no computation: no computation key, and nothing in its Computation section that the bundle\'s OKF version reads as one (under 0.3 the first fenced block, §10.3; under 0.2 the text of a top-level section), so it is not attestable. Default "warn".',
			default: "warn",
		}),
	),
	generated_at_future: Schema.optionalKey(
		LintLevel.annotate({
			title: "generated-at-future",
			description: `A concept's generated.at is more than ${GENERATED_AT_TOLERANCE_TEXT} later than now, so no verification can count yet (OKF 0.3 §5.3) and okfit verify refuses it; run okfit sync, which re-stamps it to now (commit any edits to it first). Default "warn".`,
			default: "warn",
		}),
	),
	reference_not_mounted: Schema.optionalKey(
		LintLevel.annotate({
			title: "reference-not-mounted",
			description:
				'A named reference resolves to a declared repository, but no checkout of it is present here, so the target is not checked. Default "info".',
			default: "info",
		}),
	),
	reference_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "reference-missing",
			description:
				'A named reference resolves to a mounted checkout or the consumer\'s own repository, but the path it names does not exist there. Default "warn".',
			default: "warn",
		}),
	),
	reference_undeclared: Schema.optionalKey(
		LintLevel.annotate({
			title: "reference-undeclared",
			description:
				'A link or a Publication\'s render source uses a name:path form whose name no [references.<name>] declares, so it is not resolved. A render source is reported even when the bundle declares no references. Default "warn".',
			default: "warn",
		}),
	),
	reference_local_only: Schema.optionalKey(
		LintLevel.annotate({
			title: "reference-local-only",
			description:
				'A named reference resolves only through a checkout declared in the ignored local config file, so a clean clone cannot check it. Default "info".',
			default: "info",
		}),
	),
	config_misplaced_key: Schema.optionalKey(
		LintLevel.annotate({
			title: "config-misplaced-key",
			description:
				'A config key sits in the wrong file: a consumer-only table such as [checkouts] in a mounted bundle\'s own okfit.toml. The key is ignored and the message names the right file. Default "warn".',
			default: "warn",
		}),
	),
	config_local_tracked: Schema.optionalKey(
		LintLevel.annotate({
			title: "config-local-tracked",
			description:
				'The local config file (okfit.local.toml and its two other spellings) is tracked by git, so it is no longer private to one checkout. Default "warn".',
			default: "warn",
		}),
	),
	private_concept_named: Schema.optionalKey(
		LintLevel.annotate({
			title: "private-concept-named",
			description:
				'A CLAUDE.md, AGENTS.md or README.md of the project, outside every bundle and checkout, names a concept of a bundle the config marks `private = true`. The finding never says which concept. Default "warn".',
			default: "warn",
		}),
	),
	checkout_unsettled: Schema.optionalKey(
		LintLevel.annotate({
			title: "checkout-unsettled",
			description:
				'A checkout okfit submits from has work left over: a move of the checkout that did not finish, a pull request that needs a person, or a record of them that cannot be read. It is read from this machine alone. Default "warn".',
			default: "warn",
		}),
	),
	bundle_config_invalid: Schema.optionalKey(
		LintLevel.annotate({
			title: "bundle-config-invalid",
			description:
				"A mounted bundle's own okfit.toml is missing or fails to decode, or a checkout's bundle (or its okfit.toml) is a link that leaves the checkout, so the bundle cannot be validated. Default \"error\".",
			default: "error",
		}),
	),
	profile_unloadable: Schema.optionalKey(
		LintLevel.annotate({
			title: "profile-unloadable",
			description:
				'A profile named by [bundle.profile] path or package could not be loaded (not found, outside the project, too large, not a valid manifest, or its code module failed), so the bundle validates against the defaults. Default "error".',
			default: "error",
		}),
	),
	profile_contract_unsupported: Schema.optionalKey(
		LintLevel.annotate({
			title: "profile-contract-unsupported",
			description:
				'A profile named by [bundle.profile] path or package was written for a profile contract this okfit does not support, so the bundle validates against the defaults. Default "error".',
			default: "error",
		}),
	),
	profile_code_skipped: Schema.optionalKey(
		LintLevel.annotate({
			title: "profile-code-skipped",
			description:
				'A profile named by [bundle.profile] path or package has code that did not run, because [profiles] allow_code is not true, the checkout that holds the bundle is not trusted, or a file it comes from is owned by another user. The finding says why and how many declared checks did not run. Default "info".',
			default: "info",
		}),
	),
	plugin_unloadable: Schema.optionalKey(
		LintLevel.annotate({
			title: "plugin-unloadable",
			description:
				'A plugin declared in [plugins] could not be loaded: it is not installed, is another version than the declared one, lies outside the repository, or its module failed or is no plugin of that name. Default "error".',
			default: "error",
		}),
	),
	plugin_contract_unsupported: Schema.optionalKey(
		LintLevel.annotate({
			title: "plugin-contract-unsupported",
			description:
				'A plugin declared in [plugins] was written for a plugin contract this okfit does not support, so it was not loaded. Default "error".',
			default: "error",
		}),
	),
	plugin_not_loaded: Schema.optionalKey(
		LintLevel.annotate({
			title: "plugin-not-loaded",
			description:
				'A plugin declared in [plugins] was not loaded because plugins may not run here. The finding says why, and the checks that need the plugin do not run. Default "info".',
			default: "info",
		}),
	),
	plugin_definition_clash: Schema.optionalKey(
		LintLevel.annotate({
			title: "plugin-definition-clash",
			description:
				"Two sources define the same type or tag for the bundle: its profile and a plugin's `types` or `tags` list, or the lists of two plugins. The profile's definition is used, else that of the plugin whose name sorts first. Default \"warn\".",
			default: "warn",
		}),
	),
	surface_unmatched: Schema.optionalKey(
		LintLevel.annotate({
			title: "surface-unmatched",
			description:
				'A Surface\'s resource glob matches no file or directory; legitimate in a brand-new monorepo, so it only warns. Default "warn".',
			default: "warn",
		}),
	),
	index_metadata_invalid: Schema.optionalKey(
		LintLevel.annotate({
			title: "index-metadata-invalid",
			description:
				'The bundle-root index.md frontmatter carries an okf_version that is not a quoted <major>.<minor> string, or a title, description or license that is not a string; the value is read best-effort. Default "warn".',
			default: "warn",
		}),
	),
	entry_ignored: Schema.optionalKey(
		LintLevel.annotate({
			title: "entry-ignored",
			description:
				'An entry or mapping the spec defines (a sources, verified or parameters entry, generated) lacks a REQUIRED key or has one okfit cannot read, so it is ignored (OKF 0.3 §11.2 rule 3). Default "warn".',
			default: "warn",
		}),
	),
	value_malformed: Schema.optionalKey(
		LintLevel.annotate({
			title: "value-malformed",
			description:
				'A defined value okfit cannot read in its defined shape (wrong type, unparsable timestamp, malformed optional key) is read as absent; a malformed stale_after reads as malformed, never fresh (OKF 0.3 §5.5, §11.2). Default "warn".',
			default: "warn",
		}),
	),
	value_unknown: Schema.optionalKey(
		LintLevel.annotate({
			title: "value-unknown",
			description:
				'A defined key carries a value outside its vocabulary (today: status); the value is kept and the concept is not read as current knowledge (OKF 0.3 §5.4, §11.2 rule 4). Default "warn".',
			default: "warn",
		}),
	),
	non_concept_unlisted: Schema.optionalKey(
		LintLevel.annotate({
			title: "non-concept-unlisted",
			description:
				'A .md file is not a concept (no frontmatter, or no type) and matches no glob in [bundle] non_concepts. An okfit opinion, not OKF conformance (§3.2 allows such files). Silent when non_concepts is absent. Default "warn".',
			default: "warn",
		}),
	),
	shape_section_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "shape-section-missing",
			description:
				'A concept\'s type declares a section in its shape ([types.<Name>.shape]) that is required, and the body has no heading for it. Default "warn".',
			default: "warn",
		}),
	),
	shape_section_order: Schema.optionalKey(
		LintLevel.annotate({
			title: "shape-section-order",
			description: 'A section sits out of the relative order its type\'s shape declares in `order`. Default "info".',
			default: "info",
		}),
	),
	shape_section_content: Schema.optionalKey(
		LintLevel.annotate({
			title: "shape-section-content",
			description:
				'A section its type\'s shape declares is empty, holds none of a kind of block its shape requires (a numbered list, a table, a code block), or holds fewer links than its shape requires. Its subsections count as its content. Default "warn".',
			default: "warn",
		}),
	),
	shape_section_unexpected: Schema.optionalKey(
		LintLevel.annotate({
			title: "shape-section-unexpected",
			description:
				'A section its type\'s shape does not declare, where the shape sets extra_sections = "forbid". Default "info".',
			default: "info",
		}),
	),
	shape_section_duplicate: Schema.optionalKey(
		LintLevel.annotate({
			title: "shape-section-duplicate",
			description:
				'A second heading of a section its type\'s shape declares; the first one is the section. Default "warn".',
			default: "warn",
		}),
	),
	shape_lead_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "shape-lead-missing",
			description:
				'A concept\'s type declares lead = "required" in its shape, and no text sits under the title before the first section. Default "warn".',
			default: "warn",
		}),
	),
	shape_section_words: Schema.optionalKey(
		LintLevel.annotate({
			title: "shape-section-words",
			description:
				'A section holds fewer words than the min_words its shape declares for it. Nothing is reported for a section that holds nothing at all, which shape-section-content covers. Default "warn".',
			default: "warn",
		}),
	),
	style_avoid: Schema.optionalKey(
		LintLevel.annotate({
			title: "style-avoid",
			description:
				'A concept uses a phrase the bundle\'s writing style avoids, as whole words outside code. The phrases are those of the `[styles.<name>]` that `[bundle] style` selects, which also sets the level; with none selected nothing is reported whatever this key says. Default "off".',
			default: "off",
		}),
	),
	style_sentence_length: Schema.optionalKey(
		LintLevel.annotate({
			title: "style-sentence-length",
			description:
				'A sentence of a concept holds more words than the `max_words` of the bundle\'s writing style. Headings, tables, code blocks and blockquotes are not measured. The level comes from the selected style as for style-avoid. Default "off".',
			default: "off",
		}),
	),
	hard_wrapped_paragraph: Schema.optionalKey(
		LintLevel.annotate({
			title: "hard-wrapped-paragraph",
			description:
				'A paragraph or list item is written over several source lines that its reader sees as one. Any Markdown file is judged, a concept or not, and the files `[markdown] files` names too. `okfit lint --fix` joins the lines where that leaves the rendered text as it is. It says nothing of how long a line is. Default "off".',
			default: "off",
		}),
	),
	cited_concept_missing: Schema.optionalKey(
		LintLevel.annotate({
			title: "cited-concept-missing",
			description:
				'A concept cites another by its id in a code span (`decisions/some-name`, with or without `.md`) and the bundle has no such file. Only a span that is exactly an id counts, and only when its first segment is a top-level directory of the bundle that holds concepts. The text of a link is broken-links\' to judge. Default "off".',
			default: "off",
		}),
	),
	override_unmatched: Schema.optionalKey(
		LintLevel.annotate({
			title: "override-unmatched",
			description:
				'A glob in the `files` of an [overrides.<id>] matches no file, or the override has neither `files` nor `kinds`, so it applies to nothing. A glob is judged against the files of the bundle, so one written for a file outside the bundle is reported too. An override that comes from the profile alone is not reported. Default "warn".',
			default: "warn",
		}),
	),
	path_hidden_character: Schema.optionalKey(
		LintLevel.annotate({
			title: "path-hidden-character",
			description:
				'The name of a file or a directory in the bundle holds a character a reader cannot see (a zero-width space, a direction override, a joiner, a control character), so it can look the same as another name. A directory is reported once, not once per file in it. Default "warn".',
			default: "warn",
		}),
	),
	suppression_unused: Schema.optionalKey(
		LintLevel.annotate({
			title: "suppression-unused",
			description:
				'A code named by an okfit-disable comment suppressed no finding. A code whose level is "off" for the file, or whose check did not run, is not reported. Default "warn".',
			default: "warn",
		}),
	),
	suppression_invalid: Schema.optionalKey(
		LintLevel.annotate({
			title: "suppression-invalid",
			description:
				'An okfit-disable or okfit-enable comment names no code, an unknown one, or one that no comment can suppress (a conformance error, a detected secret, or a finding about a comment). Default "warn".',
			default: "warn",
		}),
	),
	secret_detected: Schema.optionalKey(
		LintLevel.annotate({
			title: "secret-detected",
			description:
				"Betterleaks found a secret in a file, by the rules of the project's .config/betterleaks.toml or betterleaks.toml, else its built-in ones. The finding names the rule and the place, never the value. No okfit-disable comment can suppress it: use Betterleaks's own allow marker or config. Default \"error\".",
			default: "error",
		}),
	),
	markdown_rules_unloadable: Schema.optionalKey(
		LintLevel.annotate({
			title: "markdown-rules-unloadable",
			description:
				'A module named by [markdown.custom_rules.<id>] did not load, so none of its rules run: it is missing or outside the project, it threw or did not finish importing, it changed while it was loading, it exports no rule, or a rule has the name of a built-in rule or of another module\'s. Default "error".',
			default: "error",
		}),
	),
	markdown_rules_skipped: Schema.optionalKey(
		LintLevel.annotate({
			title: "markdown-rules-skipped",
			description:
				'A module named by [markdown.custom_rules.<id>] was not imported, because [profiles] allow_code is not true, the user has not granted the repository or the module changed since, the checkout that holds it is not trusted, or a file is owned by another user. Default "info".',
			default: "info",
		}),
	),
}).annotate({
	title: "Lint severities",
	description: "Per-code severity overrides. Any key omitted keeps its default.",
});

/**
 * A `[lint]` key of core's own: the snake_case spelling of a core lint code.
 *
 * @public
 */
export type LintKey = keyof typeof LintTable.fields;

/**
 * Which core codes a profile's manifest may set a default severity for in its `[lint]` table and in the `lint` of
 * each of its `[overrides.<id>]`: `true` for a code about a bundle's content (style and structure: links, indexes,
 * footnotes, supersession, required keys, types and values), `false` for every code that guards trust, provenance,
 * confinement, safety or the config. A profile is third-party data, so it may not quietly turn off what a reader relies
 * on; the project's own config can still set any code.
 *
 * Every key of {@link (LintTable:variable)} is classified here, explicitly: a new core code does not compile, and
 * the test `profileLintDefaults` fails, until someone says which side it is on. When unsure, classify it `false`: a
 * code can be opened to profiles later, and cannot be taken back once a profile relies on it.
 *
 * @public
 */
export const PROFILE_MAY_DEFAULT: Readonly<Record<LintKey, boolean>> = Object.freeze({
	// Content structure and hygiene: a profile may say how strict its own bundles are.
	broken_links: true,
	missing_index: true,
	unknown_type: true,
	required_key_missing: true,
	field_value_unknown: true,
	footnote_source_unknown: true,
	footnote_undefined: true,
	log_frontmatter: true,
	status_missing: true,
	superseded_by_orphan: true,
	superseded_by_unresolved: true,
	surface_unmatched: true,
	index_metadata_invalid: true,
	shape_section_missing: true,
	shape_section_order: true,
	shape_section_content: true,
	shape_section_unexpected: true,
	shape_section_duplicate: true,
	shape_lead_missing: true,
	shape_section_words: true,
	style_avoid: true,
	style_sentence_length: true,
	hard_wrapped_paragraph: true,
	cited_concept_missing: true,
	// Trust and provenance: who verified what, and what the stamps say.
	require_verified_unmet: false,
	verified_before_change: false,
	verified_drift: false,
	resource_changed: false,
	verified_actor_unknown: false,
	actor_prefix_unknown: false,
	actor_email: false,
	family_invalid: false,
	generated_at_drift: false,
	generated_at_future: false,
	generated_missing: false,
	computation_missing: false,
	computation_runtime_missing: false,
	legacy_timestamp: false,
	entry_ignored: false,
	value_malformed: false,
	value_unknown: false,
	stale: false,
	// Citations: what a concept says it was made from, and where.
	source_resource_missing: false,
	resource_ignored: false,
	resource_untracked: false,
	resource_outside_project: false,
	reference_not_mounted: false,
	reference_missing: false,
	reference_undeclared: false,
	reference_local_only: false,
	// Confinement and safety: what the loader reads, and what it may not follow.
	symlink_escape: false,
	walk_unreadable: false,
	read_changed: false,
	frontmatter_missing: false,
	type_missing: false,
	non_concept_unlisted: false,
	path_hidden_character: false,
	// The config itself.
	config_unknown_key: false,
	config_okf_version_stale: false,
	scaffold_invalid: false,
	override_unmatched: false,
	suppression_unused: false,
	suppression_invalid: false,
	config_misplaced_key: false,
	config_local_tracked: false,
	private_concept_named: false,
	checkout_unsettled: false,
	bundle_config_invalid: false,
	profile_unloadable: false,
	profile_contract_unsupported: false,
	profile_code_skipped: false,
	plugin_unloadable: false,
	plugin_contract_unsupported: false,
	plugin_not_loaded: false,
	plugin_definition_clash: false,
	secret_detected: false,
	markdown_rules_unloadable: false,
	markdown_rules_skipped: false,
});

/**
 * One `[lint.<namespace>]` sub-table: the severities of a profile's own codes, keyed by the code's local name in
 * snake_case (`missing_photo` sets `recipes/missing-photo`).
 *
 * @public
 */
export const LintNamespaceTable = Schema.Record(Schema.String, LintLevel)
	.annotate({
		title: "Profile lint severities",
		description:
			'`[lint.<namespace>]`: severity overrides for the codes of the profile named <namespace>, keyed by the code name without the namespace and with hyphens written as underscores: `[lint.recipes] missing_photo = "off"` sets `recipes/missing-photo`.',
	})
	.check(keysAreVisible("[lint] code key", unsafePathProblem));

/**
 * The type of a `[lint.<namespace>]` sub-table.
 * @public
 */
export type LintNamespaceTable = typeof LintNamespaceTable.Type;

/**
 * The `[lint.<family>]` sub-table of a code family core owns (`[lint.markdown]`): `default`, the level of every code of
 * the family no key names, and one key per code, spelt as in {@link (LintNamespaceTable:variable)}. `default` is declared
 * so an editor offers it.
 *
 * @public
 */
export const FamilyLintTable: Schema.Codec<LintNamespaceTable, LintNamespaceTable> = StructWithAdditional(
	Schema.Struct({
		default: Schema.optionalKey(
			LintLevel.annotate({
				title: "default",
				description: "The severity of every code of this family that no key of this table names.",
			}),
		),
	}),
	LintLevel,
)
	.annotate({
		title: "Markdown rule severities",
		description:
			'`[lint.markdown]`: the severities of the `markdown/<rule>` codes. `default` sets every rule this table does not name; any other key is one rule\'s name with hyphens written as underscores: `[lint.markdown] line_length = "off"` sets `markdown/line-length`. A rule that neither sets is off, except okfit\'s own `no_invisible_characters`, which is "warn".',
	})
	.check(keysAreVisible("[lint] code key", unsafePathProblem)) as unknown as Schema.Codec<
	LintNamespaceTable,
	LintNamespaceTable
>;

/**
 * The decoded `[lint]` table: core's keys and one {@link (LintNamespaceTable:type)} per profile namespace. The index signature
 * admits a level as well as a table (and `undefined`, so `Partial` and a spread stay assignable under
 * `exactOptionalPropertyTypes`): a TypeScript index signature covers the declared keys too. Read a
 * namespace through {@link lintNamespaceTable}, which narrows it.
 *
 * @public
 */
export type LintConfig = typeof LintTable.Type & {
	readonly [namespace: string]: LintLevel | LintNamespaceTable | undefined;
};

/**
 * The `[lint]` keys that are core's own: a name outside them is a namespace's, so it names a sub-table.
 *
 * @internal
 */
export const CORE_KEYS: ReadonlySet<string> = new Set(Object.keys(LintTable.fields));

// Core's keys are declared, and so is the table of each family core owns (`markdown`: in the published table, not in
// `LintTable`, whose fields are the list of core's codes); every other key is a profile namespace, so it holds a table.
// `StructWithAdditional` gives each key exactly one judge (a bare `String` rest would also judge the core keys), and the
// published JSON Schema is `properties` plus `additionalProperties`. A misspelt core key (a scalar) fails as a non-table.
const LintConfigSchema = StructWithAdditional(
	Schema.Struct({ ...LintTable.fields, markdown: Schema.optionalKey(FamilyLintTable) }),
	LintNamespaceTable,
)
	.annotate({
		title: "Lint severities",
		description:
			"Per-code severity overrides. Any key omitted keeps its default. A profile's codes are set in a sub-table named by the profile's namespace: [lint.recipes].",
	})
	.check(keysAreVisible("[lint] namespace", unsafePathProblem));

/**
 * The whole `[lint]` table: core's keys ({@link (LintTable:variable)}) and one `[lint.<namespace>]` sub-table per
 * profile. Its type is {@link (LintConfig:type)}.
 *
 * @public
 */
export const LintConfig: Schema.Codec<LintConfig, LintConfig> = LintConfigSchema as unknown as Schema.Codec<
	LintConfig,
	LintConfig
>;

/**
 * A code's local name (the part after the namespace) as its `[lint.<namespace>]` key: hyphens become underscores.
 * Local names hold no underscore, so two codes never share a key.
 *
 * @public
 */
export const lintKeyFor = (localName: string): string => localName.replaceAll("-", "_");

/**
 * Whether `value` is a TOML table (a non-null, non-array object): the one predicate behind `[lint]`'s prefilter, its
 * namespace sub-tables and its unknown-key report.
 *
 * @internal
 */
export const isTable = (value: unknown): value is Readonly<Record<string, LintLevel>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The level a `[lint.<namespace>]` sub-table sets under `key`, read as an own key: a decoded table is a plain object, so
 * a code whose key is `constructor`, `toString` or `hasOwnProperty` must not find the inherited member.
 *
 * @internal
 */
export const lintLevelIn = (
	table: Readonly<Record<string, LintLevel>> | undefined,
	key: string,
): LintLevel | undefined => (table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * The `[lint.<namespace>]` sub-table of `lint`, or `undefined` when there is none. A core key never names a table, and
 * a name that is only an object prototype member (`constructor`) names none.
 *
 * @public
 */
export const lintNamespaceTable = (
	lint: LintConfig | undefined,
	namespace: string,
): Readonly<Record<string, LintLevel>> | undefined => {
	if (lint === undefined || CORE_KEYS.has(namespace) || !Object.hasOwn(lint, namespace)) return undefined;
	const value: unknown = (lint as Readonly<Record<string, unknown>>)[namespace];
	return isTable(value) ? value : undefined;
};
