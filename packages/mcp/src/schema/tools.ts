import { ToolOutcome } from "@effected/mcp-kit";
import { Access, DerivedStatus, GraphNodeKind, OKF_SPEC_VERSION, Staleness } from "@okfit/core";
import {
	CheckStatusEntry,
	CitedState,
	ConfigSourceState,
	ContextCode,
	ContextMarkdownRule,
	ContextPlugin,
	ContextPluginState,
	ContextStyle,
	ContextTag,
	ContextType,
	DriftReason,
	JsonDiagnostic,
	JsonEnvelope,
	JsonFixes,
	SecurityStatus,
	SkipReason,
	StaleEnvelope,
	StyleEnvelope,
	TrustDrift,
} from "@okfit/engine";
import { Schema } from "effect";
import { BundleReadOnly, BundleRefusalMembers } from "../internal/bundleRefusal.js";
import { ConceptSummary } from "./ConceptSummary.js";

/** One Surface template inside a docs preset, as `describe_vocabulary` reports it. @public */
export const DocsPresetSurface = Schema.Struct({
	file: Schema.String,
	// The frontmatter to write, key by key: a profile's own shape (`docs_presets`), so a profile that is not
	// a built-in may carry keys of its own.
	frontmatter: Schema.Record(Schema.String, Schema.String),
	body: Schema.String,
});
/** @public */
export type DocsPresetSurface = typeof DocsPresetSurface.Type;

/** One docs-surface preset the active profile offers. @public */
export const DocsPreset = Schema.Struct({
	name: Schema.String,
	description: Schema.String,
	additive: Schema.Boolean,
	surfaces: Schema.Array(DocsPresetSurface),
});
/** @public */
export type DocsPreset = typeof DocsPreset.Type;

/**
 * Where an answer about one bundle was read from: the project the server resolved and the bundle's own directory, both
 * absolute. An agent that works in another worktree than the one the server was started in tells by them that the answer
 * is not about its files.
 */
const RootFields = { project_root: Schema.String, bundle_root: Schema.String };

/** The `bundle` input of the four plain read tools: a bundle name from the set, default the project's own. */
const BundleParam = Schema.optionalKey(
	Schema.String.annotate({
		description: "A bundle name from list_bundles; default the project's own bundle, or the only present one",
	}),
);

/** `all`: report over every bundle of the set instead of one. */
const AllParam = Schema.optionalKey(
	Schema.Boolean.annotate({
		description:
			"true reports over every bundle of the set as `okfit` prints it for the set; it cannot be combined with bundle or documents",
	}),
);

/** The long parts of the vocabulary `describe_vocabulary` leaves out until `include` names them. @public */
export const VocabularyPart = Schema.Literals(["checks", "codes", "docs_presets", "markdown_rules"]);
/** @public */
export type VocabularyPart = typeof VocabularyPart.Type;

/** `describe_vocabulary`'s arguments: the bundle to describe, the types to describe in full and the long parts to add. @public */
export const DescribeVocabularyParams = Schema.Struct({
	bundle: BundleParam,
	types: Schema.optionalKey(
		Schema.Array(Schema.String).annotate({
			description: "Type names to describe in full, in type_details: guidance, fields, scaffold options and sections",
		}),
	),
	include: Schema.optionalKey(
		Schema.Array(VocabularyPart).annotate({ description: "Long parts to add to the answer; none by default" }),
	),
});
/** @public */
export type DescribeVocabularyParams = typeof DescribeVocabularyParams.Type;

/** One concept type in brief, enough to choose one: `type_details` holds the rest of it. @public */
export const VocabularyType = Schema.Struct({
	name: ContextType.fields.name,
	description: ContextType.fields.description,
	required: ContextType.fields.required,
	require_verified: ContextType.fields.require_verified,
	origin: ContextType.fields.origin,
});
/** @public */
export type VocabularyType = typeof VocabularyType.Type;

/** `describe_vocabulary`'s found result (§5.2), the `ok: true` member, naming the bundle it describes. @public */
export const DescribeVocabularyFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	config_path: Schema.NullOr(Schema.String),
	profile: Schema.NullOr(Schema.String),
	profile_requested: Schema.NullOr(Schema.String),
	/** The plugin the profile is of, one of `plugins` (`null` when `profile` is). */
	profile_plugin: Schema.NullOr(Schema.String),
	/** What the profile says it is. */
	profile_description: Schema.NullOr(Schema.String),
	/** The bundle's plugins: the built-in one its profile is of, then every one its config declares, loaded or not. */
	plugins: Schema.Array(ContextPlugin),
	agent: Schema.NullOr(Schema.String),
	/** Every declared type in brief. */
	types: Schema.Array(VocabularyType),
	/** The types the call named, in full and in the order of `types`; omitted when it named none. */
	type_details: Schema.optionalKey(Schema.Array(ContextType)),
	tags: Schema.Array(ContextTag),
	/** The writing style the bundle selects; omitted when it selects none, or one that cannot be used. */
	style: Schema.optionalKey(ContextStyle),
	/** How to ask for what this answer leaves out. */
	more: Schema.String,
	/** The markdown rules that report somewhere in the bundle, with their settings; only when `include` names it. */
	markdown_rules: Schema.optionalKey(Schema.Array(ContextMarkdownRule)),
	/** The codes of core and of the plugins, each with its default and its severity under the config; only when `include` names it. */
	codes: Schema.optionalKey(Schema.Array(ContextCode)),
	/** The docs presets of the profile, `[]` when it has none; only when `include` names it. */
	docs_presets: Schema.optionalKey(Schema.Array(DocsPreset)),
	/** Every check the bundle's engine registers, in registry order, with its resolved severity and whether it runs; only when `include` names it. */
	checks: Schema.optionalKey(Schema.Array(CheckStatusEntry)),
	/** The state of each config file the call read: `committed`, or `rejected` with the reason where a rejected file is tolerated. */
	config_states: Schema.Array(ConfigSourceState),
});
/** @public */
export type DescribeVocabularyFound = typeof DescribeVocabularyFound.Type;

/** `describe_vocabulary`'s result: the vocabulary, or the refusal when no one bundle can be chosen. @public */
export const DescribeVocabularySuccess = ToolOutcome.envelope(DescribeVocabularyFound, BundleRefusalMembers, {
	identifier: "BundleRefusal",
});
/** @public */
export type DescribeVocabularySuccess = typeof DescribeVocabularySuccess.Type;

/** `find_style_rules`' arguments: a rule, a group or a style by `name`, or a `word`; neither for the whole style. @public */
export const FindStyleRulesParams = Schema.Struct({
	bundle: BundleParam,
	name: Schema.optionalKey(
		Schema.String.annotate({ description: "A rule, a group or a style: its id, <plugin>/<name>, or its bare name" }),
	),
	word: Schema.optionalKey(
		Schema.String.annotate({
			description: "A word or a whole phrase of at most 200 characters, in any letter case; not together with name",
		}),
	),
});
/** @public */
export type FindStyleRulesParams = typeof FindStyleRulesParams.Type;

/** `find_style_rules`' found result, the `ok: true` member: the envelope `okfit style --format json` prints. @public */
export const FindStyleRulesFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	...StyleEnvelope.fields,
});
/** @public */
export type FindStyleRulesFound = typeof FindStyleRulesFound.Type;

/** No rule, group or style has the `name` (`candidates` are near it), or several do (`candidates` are they). @public */
export const StyleNameNotFound = ToolOutcome.error("StyleNameError", {
	name: Schema.String,
	reason: Schema.Literals(["unknown", "ambiguous"]),
	candidates: Schema.Array(Schema.String),
	...RootFields,
});
/** @public */
export type StyleNameNotFound = typeof StyleNameNotFound.Type;

/** `find_style_rules`' result: what the rules say, `StyleNameNotFound`, or the refusal when no one bundle can be chosen. @public */
export const FindStyleRulesSuccess = ToolOutcome.envelope(
	FindStyleRulesFound,
	[StyleNameNotFound, ...BundleRefusalMembers],
	{ identifier: "FindStyleRulesError" },
);
/** @public */
export type FindStyleRulesSuccess = typeof FindStyleRulesSuccess.Type;

/** The `now` argument shared by the tools that read the clock: one instant or date, decoded in the handler (J-5). */
const NowParam = Schema.optionalKey(
	Schema.String.annotate({
		description:
			"ISO-8601 instant with an explicit offset (2026-09-06T00:00:00Z) or a date (2026-09-06, midnight UTC); default the current time",
	}),
);

/** What was done about the secrets in a text a tool was asked about. @public */
export const SecretsAnswer = Schema.Struct({
	checked: Schema.Boolean,
	masked: Schema.Int,
	reason: Schema.NullOr(Schema.String),
});
/** @public */
export type SecretsAnswer = typeof SecretsAnswer.Type;

/** `list_concepts`' arguments (§5.3). @public */
export const ListConceptsParams = Schema.Struct({
	bundle: BundleParam,
	type: Schema.optionalKey(Schema.String),
	tags: Schema.optionalKey(Schema.Array(Schema.String)),
	status: Schema.optionalKey(DerivedStatus),
	verified: Schema.optionalKey(Schema.Boolean),
	drifted: Schema.optionalKey(Schema.Boolean),
	code_changed: Schema.optionalKey(Schema.Boolean),
	stale: Schema.optionalKey(Schema.Boolean),
	current: Schema.optionalKey(Schema.Boolean),
	now: NowParam,
	limit: Schema.optionalKey(
		Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
			description: "Page size, 1 to 1000; default 200",
		}),
	),
	offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
/** @public */
export type ListConceptsParams = typeof ListConceptsParams.Type;

/** `list_concepts`' found result, the `ok: true` member: the page, plus the match count before paging. @public */
export const ListConceptsFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	items: Schema.Array(ConceptSummary),
	total: Schema.Int,
});
/** @public */
export type ListConceptsFound = typeof ListConceptsFound.Type;

/** `list_concepts`' result: the page, or the refusal when no one bundle can be chosen. @public */
export const ListConceptsSuccess = ToolOutcome.envelope(ListConceptsFound, BundleRefusalMembers, {
	identifier: "BundleRefusal",
});
/** @public */
export type ListConceptsSuccess = typeof ListConceptsSuccess.Type;

/**
 * The expected not-found outcome `get_concept` and `concept_neighbors` share,
 * an `ok: false` envelope member (`ToolOutcome`): the id was empty, or no
 * concept has it. `_tag` is the engine's error tag, and the roots say where it was looked for.
 *
 * @public
 */
export const ConceptNotFound = ToolOutcome.error("QueryConceptNotFoundError", {
	id: Schema.String,
	reason: Schema.Literals(["empty-id", "not-a-concept", "changed-during-read"]),
	...RootFields,
});
/** @public */
export type ConceptNotFound = typeof ConceptNotFound.Type;

/** `get_concept`'s arguments: the concept id, and the bundle to read it from. @public */
export const GetConceptParams = Schema.Struct({ bundle: BundleParam, id: Schema.String });
/** @public */
export type GetConceptParams = typeof GetConceptParams.Type;

/** `get_concept`'s found result (§5.4), the `ok: true` member. @public */
export const GetConceptFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	id: Schema.String,
	type: Schema.String,
	title: Schema.String,
	description: Schema.NullOr(Schema.String),
	status: DerivedStatus,
	/** The raw `status` text when the derived status is `unknown`; `null` otherwise. */
	raw_status: Schema.NullOr(Schema.String),
	tags: Schema.Array(Schema.String),
	path: Schema.String,
	frontmatter: Schema.Record(Schema.String, Schema.Unknown),
	raw: Schema.String,
	links: Schema.Array(
		Schema.Struct({
			to: Schema.String,
			kind: GraphNodeKind,
			source: Schema.Literals(["body", "frontmatter"]),
			field: Schema.optionalKey(Schema.String),
		}),
	),
	tier: Schema.Literals(["unverified", "machine-confirmed", "human-reviewed"]),
	integrity: Schema.Literals(["current", "drifted", "none"]),
	stale: Schema.Boolean,
	/** `Derive.staleness`; `malformed` is an unreadable `stale_after` (OKF 0.3 section 5.5). */
	staleness: Staleness,
	/** What the files the concept cites say of its verification; `changed` means read the code before trusting the concept. */
	cited: CitedState,
	/** The cited values whose files changed since the concept was verified. */
	cited_changed: Schema.Array(Schema.String),
	drift: Schema.NullOr(TrustDrift),
	replacement: Schema.NullOr(Schema.String),
	/**
	 * What was done about secrets in this answer. `masked` is how many were replaced by `<secret masked by okfit>`, which is
	 * not the file's own text. When `checked` is false, `reason` says why, and the text may hold a secret.
	 */
	secrets: SecretsAnswer,
});
/** @public */
export type GetConceptFound = typeof GetConceptFound.Type;

/** `get_concept`'s result: the concept, `ConceptNotFound`, or the refusal when no one bundle can be chosen. @public */
export const GetConceptSuccess = ToolOutcome.envelope(GetConceptFound, [ConceptNotFound, ...BundleRefusalMembers], {
	identifier: "GetConceptError",
});
/** @public */
export type GetConceptSuccess = typeof GetConceptSuccess.Type;

/** One graph neighbour: flat, with a nullable summary (J-4). @public */
export const Neighbor = Schema.Struct({
	id: Schema.String,
	kind: GraphNodeKind,
	summary: Schema.NullOr(ConceptSummary),
});
/** @public */
export type Neighbor = typeof Neighbor.Type;

/** `concept_neighbors`' found result (§5.5), the `ok: true` member. @public */
export const ConceptNeighborsFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	outgoing: Schema.Array(Neighbor),
	incoming: Schema.Array(Neighbor),
	/** The concept's own references into other bundles, one per named reference it writes. */
	cross_bundle: Schema.Array(
		Schema.Struct({
			/** The reference as written, e.g. `infra:decisions/shared`. */
			written: Schema.String,
			/** The set name of the bundle it lands in; `null` when the name maps to none. */
			bundle: Schema.NullOr(Schema.String),
			/** The concept id there; `null` unless it resolved to a concept. */
			id: Schema.NullOr(Schema.String),
			/** The engine's `ReferenceResolution` `_tag`, verbatim. */
			state: Schema.String,
		}),
	),
});
/** @public */
export type ConceptNeighborsFound = typeof ConceptNeighborsFound.Type;

/** `concept_neighbors`' arguments: the bundle and the concept id. @internal */
export const ConceptNeighborsParams = Schema.Struct({ bundle: BundleParam, id: Schema.String });
/** @internal */
export type ConceptNeighborsParams = typeof ConceptNeighborsParams.Type;

/** `concept_neighbors`' result: the neighbours, `ConceptNotFound`, or the refusal when no one bundle can be chosen. @public */
export const ConceptNeighborsSuccess = ToolOutcome.envelope(
	ConceptNeighborsFound,
	[ConceptNotFound, ...BundleRefusalMembers],
	{ identifier: "ConceptNeighborsError" },
);
/** @public */
export type ConceptNeighborsSuccess = typeof ConceptNeighborsSuccess.Type;

/**
 * `stale_report`'s arguments: the bundle or `all` of them, and an optional ISO instant decoded in the handler (J-5).
 *
 * @public
 */
export const StaleReportParams = Schema.Struct({ bundle: BundleParam, all: AllParam, now: NowParam });
/** @public */
export type StaleReportParams = typeof StaleReportParams.Type;

/** `stale_report`'s found result (§5.6) for one bundle, the `ok: true` member. @public */
export const StaleReportFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	as_of: Schema.String,
	items: Schema.Array(
		Schema.Struct({
			summary: ConceptSummary,
			stale_after: Schema.String,
			days_past: Schema.Int,
		}),
	),
	/** Concepts whose `stale_after` is present but unreadable, never fresh (OKF 0.3 section 5.5); apart from `items`. */
	malformed: Schema.Array(Schema.Struct({ id: Schema.String, stale_after: Schema.String })),
	drifted: Schema.Array(
		Schema.Struct({
			summary: ConceptSummary,
			reason: DriftReason,
			edited_by: Schema.NullOr(Schema.String),
			edited_at: Schema.NullOr(Schema.String),
		}),
	),
});
/** @public */
export type StaleReportFound = typeof StaleReportFound.Type;

/**
 * `stale_report`'s result: the report of one bundle, the set's envelope (`all: true`, the shape
 * `okfit stale --format json` prints), or the refusal when no one bundle can be chosen.
 *
 * @public
 */
export const StaleReportSuccess = ToolOutcome.envelope(
	Schema.Union([StaleReportFound, StaleEnvelope]),
	BundleRefusalMembers,
	{
		identifier: "BundleRefusal",
		// The `all: true` member is the CLI's envelope, which carries no `ok`.
		successWithoutOk: true,
	},
);
/** @public */
export type StaleReportSuccess = typeof StaleReportSuccess.Type;

/** One unsaved document for `validate_bundle`: bundle-relative posix `path`, full `text`. @internal */
export const ValidateBundleDocument = Schema.Struct({ path: Schema.String, text: Schema.String });
/** @internal */
export type ValidateBundleDocument = typeof ValidateBundleDocument.Type;

/**
 * `validate_bundle`'s arguments: the `bundle` or `all` of them, stale_report's `now`, an optional `target` OKF
 * version, plus optional unsaved `documents` (spec 4.5).
 *
 * @public
 */
export const ValidateBundleParams = Schema.Struct({
	bundle: BundleParam,
	all: AllParam,
	now: NowParam,
	target: Schema.optionalKey(
		Schema.Literal(OKF_SPEC_VERSION).annotate({
			description:
				'An OKF version to read the bundle against; only "0.3". Adds migrate diagnostics and never changes exit_code',
		}),
	),
	documents: Schema.optionalKey(Schema.Array(ValidateBundleDocument)),
	refresh: Schema.optionalKey(
		Schema.Boolean.annotate({
			description:
				"Run every check that reads outside the bundle's own files (git history, for one) again instead of reusing a stored result. The server keeps no result between calls, so every such check already runs on a call; the flag says it was asked for. Default false",
		}),
	),
});
/** @public */
export type ValidateBundleParams = typeof ValidateBundleParams.Type;

/** `validate_bundle`'s result: the CLI's JSON report, or the refusal when no one bundle can be chosen. @internal */
export const ValidateBundleSuccess = ToolOutcome.envelope(JsonEnvelope, BundleRefusalMembers, {
	identifier: "BundleRefusal",
	// The success member is the CLI's JSON report, which carries no `ok`.
	successWithoutOk: true,
});
/** @internal */
export type ValidateBundleSuccess = typeof ValidateBundleSuccess.Type;

/** The longest `text` `lint_text` takes, in UTF-16 code units. @public */
export const LINT_TEXT_LIMIT = 262_144;

/** The longest `path` `lint_text` takes, in UTF-16 code units. @public */
export const LINT_TEXT_PATH_LIMIT = 4096;

/** The most findings `lint_text` answers; `total` counts all. @public */
export const LINT_TEXT_FINDINGS = 200;

/** `lint_text`'s arguments: the text, and what file it is to be judged as. @public */
export const LintTextParams = Schema.Struct({
	text: Schema.String.annotate({ description: `The Markdown, at most ${LINT_TEXT_LIMIT} characters` }),
	path: Schema.optionalKey(
		Schema.String.annotate({
			description:
				"The file the text is meant for, at most 4096 characters, relative to the project root, or to the bundle's root with bundle: it picks the rules and is never read. Default a file outside every bundle",
		}),
	),
	bundle: Schema.optionalKey(
		Schema.String.annotate({
			description:
				"A bundle name from list_bundles, to judge the text as a file of it; default the bundle path lies in, if any",
		}),
	),
});
/** @public */
export type LintTextParams = typeof LintTextParams.Type;

/** `lint_text`'s findings, the `ok: true` member. @public */
export const LintTextFound = Schema.Struct({
	...ToolOutcome.ok,
	/** The bundle whose rules judged the text; `null` for a file outside every bundle. */
	bundle: Schema.NullOr(Schema.String),
	...RootFields,
	/** The root of `bundle`; `null` for a file outside every bundle. */
	bundle_root: Schema.NullOr(Schema.String),
	/** The path it was judged as, relative to the project root or to the bundle's root; `null` when none was given. */
	path: Schema.NullOr(Schema.String),
	/** How many rules are on there: with 0, no finding says nothing about the text. */
	rules_on: Schema.Int,
	/** All the findings, of which `diagnostics` holds the first `LINT_TEXT_FINDINGS`. */
	total: Schema.Int,
	/** The findings `okfit lint --fix` would fix. */
	fixable: Schema.Int,
	/** In the order of the text. */
	diagnostics: Schema.Array(JsonDiagnostic),
	/** `masked` is how many secrets the text holds; no message quotes one. When `checked` is false, a message may. */
	secrets: SecretsAnswer,
});
/** @public */
export type LintTextFound = typeof LintTextFound.Type;

/** `lint_text`'s result: the findings, or the refusal when the bundle cannot be chosen. @public */
export const LintTextSuccess = ToolOutcome.envelope(LintTextFound, BundleRefusalMembers, {
	identifier: "BundleRefusal",
});
/** @public */
export type LintTextSuccess = typeof LintTextSuccess.Type;

/**
 * `apply_migration_fixes`' arguments. No `documents` and no `now`: the fixes are planned over disk only, and the
 * clock is the Effect clock.
 *
 * @public
 */
export const ApplyMigrationFixesParams = Schema.Struct({
	bundle: BundleParam,
	target: Schema.Literal(OKF_SPEC_VERSION).annotate({ description: 'The OKF version to migrate to; only "0.3"' }),
	files: Schema.optionalKey(
		Schema.Array(Schema.String).annotate({
			description: "Concept ids or project-relative paths to fix; default the whole bundle",
		}),
	),
	only: Schema.optionalKey(
		Schema.Array(Schema.Literals(["okf-version", "root-relative-path"])).annotate({
			description: "Fix kinds to apply; default both",
		}),
	),
	dry_run: Schema.optionalKey(
		Schema.Boolean.annotate({ description: "Plan and report without writing anything; default false" }),
	),
});
/** @public */
export type ApplyMigrationFixesParams = typeof ApplyMigrationFixesParams.Type;

/** `apply_migration_fixes`' present result, the `ok: true` member: the CLI's `fixes` object (applied, refused, drifts, dry_run), flattened, naming the bundle it acted on. @internal */
export const ApplyMigrationFixesFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	/** `bundle_root` under its earlier name. */
	root: Schema.String,
	target: Schema.String,
	...JsonFixes.fields,
});
/** @internal */
export type ApplyMigrationFixesFound = typeof ApplyMigrationFixesFound.Type;

/** `apply_migration_fixes`' result: the plan or write report, or the refusal when no one bundle can be chosen. @public */
export const ApplyMigrationFixesSuccess = ToolOutcome.envelope(ApplyMigrationFixesFound, BundleRefusalMembers, {
	identifier: "BundleRefusal",
});
/** @public */
export type ApplyMigrationFixesSuccess = typeof ApplyMigrationFixesSuccess.Type;

/**
 * `apply_lint_fixes`' arguments. No `documents` and no `now`, as for `apply_migration_fixes`.
 *
 * @public
 */
export const ApplyLintFixesParams = Schema.Struct({
	bundle: BundleParam,
	outside: Schema.optionalKey(
		Schema.Boolean.annotate({
			description:
				"true fixes the files [markdown] files names outside every bundle, and no bundle (not with bundle); default false",
		}),
	),
	files: Schema.optionalKey(
		Schema.Array(Schema.String).annotate({
			description:
				"Concept ids or project-relative paths to fix, with outside project-relative paths only; default every file",
		}),
	),
	codes: Schema.optionalKey(
		Schema.Array(Schema.String).annotate({
			description: "Codes to fix, or a namespace such as markdown; default every code with a safe fix",
		}),
	),
	dry_run: Schema.optionalKey(
		Schema.Boolean.annotate({ description: "Plan and report without writing anything; default false" }),
	),
});
/** @public */
export type ApplyLintFixesParams = typeof ApplyLintFixesParams.Type;

/** `apply_lint_fixes`' present result, the `ok: true` member: what `okfit lint --fix` reports for one bundle, or for the files outside them. @public */
export const ApplyLintFixesFound = Schema.Struct({
	...ToolOutcome.ok,
	/** The bundle that was fixed; `null` with `outside`. */
	bundle: Schema.NullOr(Schema.String),
	...RootFields,
	/** The root of `bundle`; `null` with `outside`, whose paths are the project root's. */
	bundle_root: Schema.NullOr(Schema.String),
	/** The files written, or with `dry_run` that would be. */
	applied: Schema.Array(Schema.Struct({ path: Schema.String, codes: Schema.Array(Schema.String) })),
	/** The files with a fix to apply that were not written, and why. */
	refused: Schema.Array(
		Schema.Struct({ file: Schema.String, codes: Schema.Array(Schema.String), reason: Schema.String }),
	),
	/** The ids of the verified concepts whose verification this ended: a human verifies them again. */
	drifts: Schema.Array(Schema.String),
	/** `false` when the fixes of a file kept changing each other; each such file is in `refused`. */
	settled: Schema.Boolean,
	dry_run: Schema.Boolean,
});
/** @public */
export type ApplyLintFixesFound = typeof ApplyLintFixesFound.Type;

/** `apply_lint_fixes`' result: the plan or write report, or the refusal when no one bundle can be chosen or the bundle is read-only. @public */
export const ApplyLintFixesSuccess = ToolOutcome.envelope(
	ApplyLintFixesFound,
	[BundleReadOnly, ...BundleRefusalMembers],
	{ identifier: "ApplyLintFixesRefusal" },
);
/** @public */
export type ApplyLintFixesSuccess = typeof ApplyLintFixesSuccess.Type;

/**
 * `apply_generated_stamps`' arguments. No `now`, as for `apply_migration_fixes`.
 *
 * @public
 */
export const ApplyGeneratedStampsParams = Schema.Struct({
	bundle: BundleParam,
	ids: Schema.Array(Schema.String).annotate({
		description: "Ids of the concepts to stamp, as list_concepts gives them",
	}),
	dry_run: Schema.optionalKey(
		Schema.Boolean.annotate({ description: "Plan and report without writing anything; default false" }),
	),
});
/** @public */
export type ApplyGeneratedStampsParams = typeof ApplyGeneratedStampsParams.Type;

/** `apply_generated_stamps`' present result, the `ok: true` member: what `okfit sync --only generated` reports for the named concepts. @public */
export const ApplyGeneratedStampsFound = Schema.Struct({
	...ToolOutcome.ok,
	bundle: Schema.String,
	...RootFields,
	/** The concepts written, or with `dry_run` that would be, and the `generated.at` each then has (`null` when it has none). */
	applied: Schema.Array(
		Schema.Struct({ id: Schema.String, path: Schema.String, generated_at: Schema.NullOr(Schema.String) }),
	),
	/** The ids whose stamp is already of the text they have. */
	unchanged: Schema.Array(Schema.String),
	/** The concepts that were not stamped, and why. */
	refused: Schema.Array(Schema.Struct({ id: Schema.String, code: SkipReason, reason: Schema.String })),
	/** The ids of the verified concepts among `applied` whose verification does not hold for them: a human verifies them again. */
	drifts: Schema.Array(Schema.String),
	dry_run: Schema.Boolean,
});
/** @public */
export type ApplyGeneratedStampsFound = typeof ApplyGeneratedStampsFound.Type;

/** `apply_generated_stamps`' result: the plan or write report, or the refusal when an id names no concept, no one bundle can be chosen or the bundle is read-only. @public */
export const ApplyGeneratedStampsSuccess = ToolOutcome.envelope(
	ApplyGeneratedStampsFound,
	[ConceptNotFound, BundleReadOnly, ...BundleRefusalMembers],
	{ identifier: "ApplyGeneratedStampsRefusal" },
);
/** @public */
export type ApplyGeneratedStampsSuccess = typeof ApplyGeneratedStampsSuccess.Type;

/** One row of `list_bundles`: a bundle of the set, with the shared fields `okfit validate --format json` reports. @public */
export const ListedBundle = Schema.Struct({
	name: Schema.String,
	path: Schema.String,
	access: Access,
	state: Schema.Literals(["present", "not-mounted", "invalid"]),
	declared_in: Schema.Literals(["project", "local"]),
	purpose: Schema.NullOr(Schema.String),
	description: Schema.NullOr(Schema.String),
	/** `null` when the bundle is not present or failed to load. */
	concepts: Schema.NullOr(Schema.Number),
	/** Why a present bundle failed to load, as one plain line of at most 500 characters; absent otherwise. */
	error: Schema.optionalKey(Schema.String),
	okf_version: Schema.NullOr(Schema.String),
	profile: Schema.NullOr(Schema.String),
	/** Its plugins and what became of each; `describe_vocabulary` says why one did not load. Empty when it is not present. */
	plugins: Schema.Array(Schema.Struct({ name: Schema.String, state: ContextPluginState })),
	/** Why it is not mounted, as one clause; absent in every other state. */
	reason: Schema.optionalKey(Schema.String),
	/** What made it read-only: checkout names, `[bundles.<name>]`, `okfit.toml` for the bundle's own config, and `code repository` for the bundle a mounted code repository has at home; absent when read-write. */
	read_only_by: Schema.optionalKey(Schema.Array(Schema.String)),
	/** Present and `true` when the config marks the bundle private: a public file must not name its concepts. */
	private: Schema.optionalKey(Schema.Literal(true)),
});
/** @public */
export type ListedBundle = typeof ListedBundle.Type;

/** `list_bundles`' result: every bundle the config declares, in declaration order. @public */
export const ListBundlesSuccess = Schema.Struct({
	project_root: Schema.String,
	own: Schema.NullOr(Schema.String),
	bundles: Schema.Array(ListedBundle),
	/** What okfit checks in the project and what it does not: the object `okfit context` reports. */
	security: SecurityStatus,
});
/** @public */
export type ListBundlesSuccess = typeof ListBundlesSuccess.Type;
