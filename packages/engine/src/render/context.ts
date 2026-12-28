import { UntrustedText } from "@effected/kit";
import type { Access, ScaffoldDefinition, ShapeNote } from "@okfit/core";
import {
	CONFIG_SCHEMA_VERSION,
	DiagnosticSeverity,
	LintCode,
	LintLevel,
	OkfitConfig,
	Profile,
	Scaffold,
	Shape,
	Style,
} from "@okfit/core";
import { Equal, Option, Result, Schema } from "effect";
import { CheckStatusEntry, ConfigSourceState } from "../checks/status.js";
import type { ContextBundle, ContextCheckout } from "../config/contextBundles.js";
import type { EnclosingCheckout } from "../config/enclosing.js";
import type { ProfileProse } from "../config/prose.js";
import { NO_PROFILE_PROSE, isProfileProse } from "../config/prose.js";
import { scaffoldsOf } from "../config/scaffolds.js";
import type { BundleState } from "../config/set.js";
import { mergeConfig } from "../config/severityLayers.js";
import type { ProfileStanding } from "../grants/held.js";
import { HeldReason, NO_STANDING, ProfileGrantState } from "../grants/held.js";
import type { Composition } from "../plugins/compose.js";
import { compositionOf } from "../plugins/compose.js";
import type { LoadedProfile } from "../profiles/load.js";
import { ProfileCodeState } from "../profiles/load.js";
import { JsonConfigSource, SetDiagnosticsField, copyConfigSources } from "./json.js";
import { ContextMarkdownRule, describeMarkdownRules } from "./markdownRules.js";
import { untrustedLine } from "./plainLine.js";
import { SecurityStatus } from "./security.js";
import { ReportSource } from "./source.js";

/** One enumerated value of a `fields[]` entry. @public */
export const ContextFieldValue = Schema.Struct({
	name: Schema.String,
	description: Schema.String,
});
/** @public */
export type ContextFieldValue = typeof ContextFieldValue.Type;

/**
 * One `types[].fields[]` entry: a `[types.<Name>.fields.<key>]` declaration
 * flattened for a consumer. `values` keeps the declaration's own order (it
 * is a vocabulary, and the config author chose the order); `kind` is
 * `"path"` or `null`.
 *
 * @public
 */
export const ContextField = Schema.Struct({
	name: Schema.String,
	description: Schema.String,
	kind: Schema.NullOr(Schema.Literal("path")),
	values: Schema.NullOr(Schema.Array(ContextFieldValue)),
});
/** @public */
export type ContextField = typeof ContextField.Type;

/**
 * Where a type or a tag of the config was declared: `profile` (the bundle's profile declares it and the project's files
 * change nothing of it), `project` (only the project's own files declare it, or the bundle has no profile) or `both` (the
 * profile declares it and the project's files change what it says).
 *
 * @public
 */
export const ContextOrigin = Schema.Literals(["profile", "project", "both"]);
/** @public */
export type ContextOrigin = typeof ContextOrigin.Type;

/**
 * One option of a concept scaffold: what `okfit new --set <name>=<value>` may set. `values` keeps the declaration's own
 * order, and is `null` for a free-text option; `kind` is `"path"` or `null`.
 *
 * @public
 */
export const ContextScaffoldOption = Schema.Struct({
	name: Schema.String,
	description: Schema.String,
	required: Schema.Boolean,
	kind: Schema.NullOr(Schema.Literal("path")),
	values: Schema.NullOr(Schema.Array(ContextFieldValue)),
});
/** @public */
export type ContextScaffoldOption = typeof ContextScaffoldOption.Type;

/**
 * How a new concept of a type is made, as `okfit new` will make it: the file pattern (relative to the bundle root, with
 * `{option}` and `{slug}` placeholders) and the options it takes, in the order the scaffold declares them.
 *
 * @public
 */
export const ContextScaffold = Schema.Struct({
	file: Schema.String,
	options: Schema.Array(ContextScaffoldOption),
});
/** @public */
export type ContextScaffold = typeof ContextScaffold.Type;

/**
 * One section of a type's shape, its defaults filled in. `heading` is what a new section is headed with; a heading that
 * reads the same up to letter case and punctuation counts too, and so does each of `aliases`. `contains` names the
 * kinds of block the section must hold, `min_links` how many links. `min_words` and `role` are `null` when the shape sets
 * none; nothing checks either.
 *
 * @public
 */
export const ContextShapeSection = Schema.Struct({
	id: Schema.String,
	heading: Schema.String,
	aliases: Schema.Array(Schema.String),
	required: Schema.Boolean,
	allow_empty: Schema.Boolean,
	contains: Schema.Array(Shape.ContentKind),
	min_links: Schema.Int,
	min_words: Schema.NullOr(Schema.Int),
	role: Schema.NullOr(Schema.Literals(["procedure", "explanation"])),
});
/** @public */
export type ContextShapeSection = typeof ContextShapeSection.Type;

/**
 * The structure a concept body of a type holds (`[types.<Name>.shape]`), as the `shape` check reads it. `lead` is
 * `required` when text must sit under the title, `extra_sections` is `forbid` when a section the shape does not name is
 * reported, `order` lists the ids whose relative order counts, and `sections` holds those first, in that order, then the
 * others by id. `notes` says, one plain line each, what in the declaration has no effect and why.
 *
 * @public
 */
export const ContextShape = Schema.Struct({
	lead: Schema.Literals(["optional", "required"]),
	extra_sections: Schema.Literals(["allow", "forbid"]),
	order: Schema.Array(Schema.String),
	sections: Schema.Array(ContextShapeSection),
	notes: Schema.Array(Schema.String),
});
/** @public */
export type ContextShape = typeof ContextShape.Type;

/**
 * One `types[]` entry (M-15). `required`, `require_verified` and `fields`
 * carry the constraints `validate` enforces (issue #33): without them an
 * agent learns that `Interface` exists but not that it requires `kind`, nor
 * which values `kind` accepts, until a lint error says so.
 *
 * @public
 */
export const ContextType = Schema.Struct({
	name: Schema.String,
	description: Schema.NullOr(Schema.String),
	guidance: Schema.NullOr(Schema.String),
	required: Schema.NullOr(Schema.Array(Schema.String)),
	require_verified: Schema.NullOr(Schema.Boolean),
	fields: Schema.Array(ContextField),
	/** Where the type was declared. */
	origin: ContextOrigin,
	/**
	 * How `okfit new` makes a concept of the type, or `null` when the type's scaffold does not fit (then `scaffold_error`
	 * says why, as one plain line; it is `null` otherwise).
	 */
	scaffold: Schema.NullOr(ContextScaffold),
	scaffold_error: Schema.NullOr(Schema.String),
	/**
	 * The keys the type requires that `okfit new` leaves out when it is given the options `scaffold` marks required and no
	 * other: the author adds them by hand, or gives the option that fills one. Empty when there are none, and when `scaffold`
	 * is `null` (nothing is made then).
	 */
	pending: Schema.Array(Schema.String),
	/** What a concept body of the type holds, or `null` for a type that declares no shape (or `shape = false`). */
	shape: Schema.NullOr(ContextShape),
});
/** @public */
export type ContextType = typeof ContextType.Type;

/**
 * The writing style a bundle's config selects: its name, whom it is for (`null` when it does not say), and `guidance`, what it
 * asks of a writer, one line per rule and per phrase to avoid. Description and guidance are text from a config, each cleaned
 * to one plain line whoever wrote it.
 *
 * @public
 */
export const ContextStyle = Schema.Struct({
	name: Schema.String,
	description: Schema.NullOr(Schema.String),
	guidance: Schema.Array(Schema.String),
});
/** @public */
export type ContextStyle = typeof ContextStyle.Type;

/** One `tags[]` entry (M-15). @public */
export const ContextTag = Schema.Struct({
	name: Schema.String,
	description: Schema.NullOr(Schema.String),
	/** Where the tag was declared. */
	origin: ContextOrigin,
});
/** @public */
export type ContextTag = typeof ContextTag.Type;

/**
 * Why a profile's code did not run, as a word (`reason`) and the exact command or config edit that lifts the hold (`remedy`,
 * `null` when the user has none to run: the editor holds all code). `null` in `ContextProfileSource` when the code ran, or
 * there is no code to hold. The remedy is the engine's own text; the words that say why stay in the finding.
 *
 * @public
 */
export const ContextProfileHeld = Schema.Struct({
	reason: HeldReason,
	remedy: Schema.NullOr(Schema.String),
});
/** @public */
export type ContextProfileHeld = typeof ContextProfileHeld.Type;

/**
 * The profile-code grant that covers, or fails to cover, the bundle's profile: its `state`, when it was made (`at`, an ISO
 * time, `null` when none was) and, for a `track` grant, whether the profile's digest is still the one recorded
 * (`digest_matches`; `null` when none was compared). `null` in `ContextProfileSource` for a built-in profile and one with no
 * code module, which no grant is about.
 *
 * @public
 */
export const ContextProfileGrant = Schema.Struct({
	state: ProfileGrantState,
	at: Schema.NullOr(Schema.String),
	digest_matches: Schema.NullOr(Schema.Boolean),
});
/** @public */
export type ContextProfileGrant = typeof ContextProfileGrant.Type;

/**
 * The profile a bundle's config came from: where it was found (`builtin`, `path` or `package`), its name (also the
 * namespace of its codes and check ids), its own `version` and `description` (`null` when it states none; both are the
 * profile's own prose, cleaned to one plain line), the contract major it was written for, where it was read from
 * (`null` for a built-in; for a profile of a `[bundle.profile]` table, the `path` as the config wrote it, relative to the
 * project and never an absolute path, or the package's name; the text is the config's own, so a front end cleans it),
 * whether its code module `ran`, the profile has `none`, or the code was `disallowed` by the project's config
 * (`[profiles] allow_code = false`) or its checkout is `untrusted` (not `trusted` in the project's config), and whether its
 * manifest is `committed` or `rejected`. `builtin`, `path` and `package`, `ran`, `none`, `disallowed` and `untrusted`, and
 * `committed` are produced today (in the last two the manifest is read and the code never runs); `rejected` is reserved: a profile that does not load is
 * reported as a `profile-unloadable` or `profile-contract-unsupported` finding on the config file and the bundle has no
 * `profile_source`. `code_state` is the loader's `ProfileCodeState` and `origin` its `ProfileOrigin`. `code_owner_note` is
 * okfit's own sentence saying that the owner of the working directory was taken to be the user (the platform reports no user
 * id), which is the weaker check of who may have profile code run; `null` when the user is known. It is about the project, so
 * it is the same for every bundle and every profile, one with no code included.
 *
 * @public
 */
export const ContextProfileSource = Schema.Struct({
	origin: Schema.Literals(["builtin", "path", "package"]),
	name: Schema.String,
	version: Schema.NullOr(Schema.String),
	description: Schema.NullOr(Schema.String),
	contract: Schema.Int,
	path: Schema.NullOr(Schema.String),
	code_state: ProfileCodeState,
	code_owner_note: Schema.NullOr(Schema.String),
	state: Schema.Literals(["committed", "rejected"]),
	held: Schema.NullOr(ContextProfileHeld),
	grant: Schema.NullOr(ContextProfileGrant),
});
/** @public */
export type ContextProfileSource = typeof ContextProfileSource.Type;

/**
 * One code a finding can carry: a core lint code (`owner` is `core`) or a code a profile declares (the qualified code
 * `<profile>/<name>`, `owner` the profile): the severity its owner gives it (`default`), the severity it resolves to under
 * the config (`severity`, `off` when the project turned it off), what a finding with it means (a profile's own prose,
 * cleaned to one plain line) and where a finding with it reports (`source`).
 *
 * @public
 */
export const ContextCode = Schema.Struct({
	code: Schema.String,
	owner: Schema.String,
	source: ReportSource,
	default: LintLevel,
	severity: Schema.Union([DiagnosticSeverity, Schema.Literal("off")]),
	description: Schema.String,
});
/** @public */
export type ContextCode = typeof ContextCode.Type;

/**
 * The `--trust` summary: how many concepts have drifted, are stale, or are
 * unverified, with the first five drifted and stale ids (sorted). Counts
 * overlap (a concept can be both drifted and stale).
 *
 * @public
 */
export const ContextTrust = Schema.Struct({
	concepts: Schema.Int,
	drifted: Schema.Int,
	stale: Schema.Int,
	unverified: Schema.Int,
	drifted_ids: Schema.Array(Schema.String),
	stale_ids: Schema.Array(Schema.String),
	/** Concepts that cite a file that changed since a human verified them. */
	code_changed: Schema.Int,
	/** Verified concepts that cite files whose digests their verification did not record. */
	code_not_recorded: Schema.Int,
});
/** @public */
export type ContextTrust = typeof ContextTrust.Type;

/**
 * One declared bundle of a run over a bundle set, as `context` lists it: where it is, its access and state, where it was
 * declared, and what it is for. `description` is the root `index.md`'s, `purpose` the checkout's it sits in; each is
 * `null` when there is none (and always for a bundle that is not mounted).
 *
 * @public
 */
export const ContextBundleEnvelope = Schema.Struct({
	name: Schema.String,
	path: Schema.String,
	access: Schema.Literals(["read", "read-write"] satisfies ReadonlyArray<Access>),
	/** What made it read-only: checkout names, `[bundles.<name>]`, and `okfit.toml` for the bundle's own config. Omitted when read-write. */
	read_only_by: Schema.optionalKey(Schema.Array(Schema.String)),
	state: Schema.Literals(["present", "not-mounted", "invalid"] satisfies ReadonlyArray<BundleState>),
	/** Why it is `not-mounted`, as one clause. */
	reason: Schema.optionalKey(Schema.String),
	declared_in: Schema.Literals(["project", "local"]),
	/** Present and `true` when the config marks it private: a public file must not name its concepts. */
	private: Schema.optionalKey(Schema.Literal(true)),
	description: Schema.NullOr(Schema.String),
	purpose: Schema.NullOr(Schema.String),
});
/** @public */
export type ContextBundleEnvelope = typeof ContextBundleEnvelope.Type;

/**
 * One declared checkout of a run over a bundle set, as `context` lists it. `repo` is the normalised identity; `path`
 * is relative to the project root with `/` separators when inside it, else absolute. `purpose`, `layout`,
 * `start_here` and `bundles` (the consumer's declared selection) are omitted when the config did not set them.
 * These text fields come from config files, and a mounted repository's own root config is another repository's content:
 * a consumer that injects them into a model's context treats them as untrusted data.
 *
 * @public
 */
export const ContextCheckoutEnvelope = Schema.Struct({
	name: Schema.String,
	repo: Schema.String,
	path: Schema.String,
	kind: Schema.Literals(["submodule", "clone", "path"]),
	managed: Schema.Boolean,
	access: Schema.Literals(["read", "read-write"] satisfies ReadonlyArray<Access>),
	state: Schema.Literals(["present", "not-mounted", "invalid"]),
	declared_in: Schema.Literals(["project", "local"]),
	/** Present and `true` when the config marks it private: a public file must not name its concepts. */
	private: Schema.optionalKey(Schema.Literal(true)),
	purpose: Schema.optionalKey(Schema.String),
	layout: Schema.optionalKey(Schema.String),
	start_here: Schema.optionalKey(Schema.String),
	/** Why a present checkout gives no bundle, as one clause. */
	no_bundles: Schema.optionalKey(Schema.String),
	bundles: Schema.optionalKey(Schema.Array(Schema.String)),
	/** Why `okfit bundles mount` would not act on it although it is declared: a left-over git directory, or a declaration that cannot be managed as written. */
	blocked: Schema.optionalKey(Schema.Literals(["leftover-module", "config", "not-initialized"])),
	/** How a contribution reaches the checkout; only a managed, present, read-write checkout with a `[contribute]` has it. */
	submit: Schema.optionalKey(
		Schema.Struct({
			flow: Schema.Literals(["pull-request", "push"]),
			sign: Schema.Boolean,
			rules: Schema.Literals(["checked", "not-checked"]),
			mismatches: Schema.Array(Schema.String),
		}),
	),
});
/** @public */
export type ContextCheckoutEnvelope = typeof ContextCheckoutEnvelope.Type;

/** A checkout a project mounts read-only, and the config file that decides it. */
const ContextReadOnlyCheckout = Schema.Struct({ name: Schema.String, path: Schema.String, config: Schema.String });

/**
 * The checkout the project root lies in, when a config above it declares one: another project mounts this repository
 * there. `access` is what that project may do in it, `config` the file that declares it and `sources` every file read for
 * the answer. `read_only_by` is the checkout that makes it `read` (this one, or one around it) with the file to change, and
 * `read_only` lists every checkout that project mounts read-only. `own_config` is `true` when a config lies between the
 * project root and the checkout's root, or at the latter. Paths are absolute. A `name` comes from a config file: a
 * consumer treats it as untrusted data.
 *
 * @public
 */
export const ContextEnclosingCheckout = Schema.Struct({
	name: Schema.String,
	path: Schema.String,
	access: Schema.Literals(["read", "read-write"] satisfies ReadonlyArray<Access>),
	config: Schema.String,
	read_only_by: Schema.optionalKey(ContextReadOnlyCheckout),
	read_only: Schema.Array(ContextReadOnlyCheckout),
	own_config: Schema.Boolean,
	sources: Schema.Array(Schema.String),
});
/** @public */
export type ContextEnclosingCheckout = typeof ContextEnclosingCheckout.Type;

/**
 * M-15's envelope: schema 1, snake_case, orientation data only. Distinct
 * from `JsonEnvelope` (`render/json.ts`) — `context` never runs conformance
 * or lint checks, so there is no `diagnostics` array and no `exit_code`
 * field at all.
 *
 * Every field is `Schema.NullOr`, never `Schema.optionalKey`: a consumer
 * (the two hook scripts) reads a fixed key set and gets JSON `null` for an
 * absent value, rather than having to distinguish a missing key from a
 * null one. This is a deliberate difference from `JsonDiagnostic`'s
 * `range`, which is `optionalKey` and omitted when absent
 * (`render/json.ts:14,68`).
 *
 * `profile_requested` (final-review Important 1) is the profile name the
 * config asked for after the K-4 default rule — `resolveProjectConfig`'s
 * own `profileName` — and is `null` only when no config file was found at
 * all. `profile` keeps its original meaning (the resolved profile's name,
 * or `null` when the requested name is unknown or `"none"`). The two
 * differ exactly when a config named an unrecognised profile: `profile`
 * is `null` but `profile_requested` still names what was asked for, so a
 * consumer can tell "no profile configured" apart from "an unknown profile
 * was configured".
 *
 * `config_schema_version` is `@okfit/core`'s `CONFIG_SCHEMA_VERSION`,
 * stamped by {@link contextEnvelope} itself -- callers cannot pass or fake
 * it (okfit #137).
 *
 * `bundle_root` and `index_path` are `null`, and `index_exists` is `false`, when the config describes a bundle set with
 * no bundle of its own (no `[bundle]` table beside `[bundles.*]`, `[checkouts.*]` or `[bundle_set]`): the fields
 * describe the project's own bundle, and there is none. Then `profile`, `profile_requested` and `trust` are `null` and
 * `types` and `tags` are empty too; `bundles` lists the declared bundles. Every config with a bundle of its own has
 * strings in both fields, as always.
 *
 * `cli_version` is the `@okfit/cli` version that printed the envelope
 * (`CLI_VERSION`), `null` when the envelope was built outside the CLI (the
 * MCP `describe_vocabulary` tool). The agent plugin's SessionStart hook
 * compares it to the minimum CLI it expects and treats a missing or `null`
 * value as an outdated CLI (okfit #221).
 *
 * @public
 */
export const ContextEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	/** The findings of the set itself, when it has some (see `SetDiagnosticsField`). */
	diagnostics: SetDiagnosticsField,
	config_schema_version: Schema.String,
	cli_version: Schema.NullOr(Schema.String),
	project_root: Schema.String,
	bundle_root: Schema.NullOr(Schema.String),
	config_path: Schema.NullOr(Schema.String),
	profile: Schema.NullOr(Schema.String),
	profile_requested: Schema.NullOr(Schema.String),
	/** Where the resolved profile came from; `null` when `profile` is. */
	profile_source: Schema.NullOr(ContextProfileSource),
	index_path: Schema.NullOr(Schema.String),
	index_exists: Schema.Boolean,
	/**
	 * The root `index.md`, read once and confined to the bundle (at most its first 2,000,000 bytes), and its whole size.
	 * Present only when the caller asked for it (`okfit context --index-text`): the session-start hook prints the index
	 * into an agent's context and must not open the path itself (#524).
	 */
	index_text: Schema.optionalKey(Schema.String),
	index_bytes: Schema.optionalKey(Schema.Number),
	/** `true` only with `--index-text`, when `index_exists` but the file could not be read: no `index_text` then (#524). */
	index_unreadable: Schema.optionalKey(Schema.Literal(true)),
	actors: Schema.Struct({ agent: Schema.NullOr(Schema.String) }),
	types: Schema.Array(ContextType),
	tags: Schema.Array(ContextTag),
	/** The writing style the bundle selects with `[bundle] style`. Omitted when it selects none, or a name no style has. */
	style: Schema.optionalKey(ContextStyle),
	/** The markdown rules that report somewhere in the bundle, with their settings; one that is off everywhere is left out. */
	markdown_rules: Schema.Array(ContextMarkdownRule),
	/** Core's lint codes (`owner` is `core`) and the profile's own, sorted by code. */
	codes: Schema.Array(ContextCode),
	trust: Schema.NullOr(ContextTrust),
	/** Every declared bundle, in declaration order. Present only when the caller read a bundle set. */
	bundles: Schema.optionalKey(Schema.Array(ContextBundleEnvelope)),
	/** Every declared checkout, in declaration order. Omitted (never an empty array) when the config declares none. */
	checkouts: Schema.optionalKey(Schema.Array(ContextCheckoutEnvelope)),
	/** The checkout another project declares around the project root. Omitted when there is none. */
	enclosing_checkout: Schema.optionalKey(ContextEnclosingCheckout),
	/** The config files that were loaded. Present only when the caller read a bundle set. */
	config_sources: Schema.optionalKey(Schema.Array(JsonConfigSource)),
	/**
	 * Every check the described bundle's engine registers, in registry order, with its resolved severity and whether it
	 * runs. Empty when the envelope describes no loadable bundle (a set with no bundle of its own, or an invalid one).
	 */
	checks: Schema.Array(CheckStatusEntry),
	/** The state of every config source the command read; a source is `rejected` only where the caller tolerates a rejected file. */
	config_states: Schema.Array(ConfigSourceState),
	/** What okfit checks in the project and what it does not. Present only when the caller read a bundle set. */
	security: Schema.optionalKey(SecurityStatus),
});
/** @public */
export type ContextEnvelope = typeof ContextEnvelope.Type;

/**
 * What a bundle's profile adds to its context: where the profile came from, the codes it declares, and for each type
 * and tag where it was declared (and for each type how a concept of it is made and what its body holds). Built by {@link describeProfile}.
 *
 * @public
 */
export interface ProfileDescription {
	/** `null` for a bundle with no profile. */
	readonly source: ContextProfileSource | null;
	/** The profile's codes, sorted by code. */
	readonly codes: ReadonlyArray<ContextCode>;
	readonly types: ReadonlyMap<
		string,
		{
			readonly origin: ContextOrigin;
			readonly scaffold: ContextScaffold | null;
			readonly scaffoldError: string | null;
			readonly pending: ReadonlyArray<string>;
			readonly shape: ContextShape | null;
		}
	>;
	readonly tags: ReadonlyMap<string, ContextOrigin>;
}

/** Where `name` of one of the config's tables was declared: by `profile`'s own definitions, the project's files, or both. */
const originOf = (
	base: Readonly<Record<string, unknown>> | undefined,
	merged: Readonly<Record<string, unknown>> | undefined,
	name: string,
): ContextOrigin => {
	if (base === undefined || !Object.hasOwn(base, name)) return "project";
	return Equal.equals(base[name], merged?.[name]) ? "profile" : "both";
};

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A scaffold as the envelope lists it: its options in declaration order, a profile's prose in them cleaned. An option's
 * words come from where the scaffold got them: the declared `[types.<Name>.scaffold.options]` when the config declares
 * any, else the type's `fields` (the derived scaffold copies a required field's description and values into its
 * option). Each is a profile's or the project's by the config path it was written at; what okfit derives itself
 * (`title`, `description`, a key with no field) is okfit's own.
 */
const scaffoldEntry = (
	definition: ScaffoldDefinition,
	type: string,
	config: OkfitConfig,
	prose: ProfileProse,
): ContextScaffold => {
	const declared = config.types?.[type]?.scaffold?.options !== undefined;
	/** The text of an option, cleaned when the config path it was written at is a profile's. */
	const text = (value: string, option: string, ...rest: ReadonlyArray<string>): string => {
		const path = declared
			? ["types", type, "scaffold", "options", option, ...rest]
			: ["types", type, "fields", option, ...rest];
		return isProfileProse(prose, ...path) ? untrustedLine(value) : value;
	};
	return {
		file: definition.file,
		options: Object.entries(definition.options).map(([name, option]) => ({
			name,
			description: text(option.description, name, "description"),
			required: option.required ?? false,
			kind: option.kind ?? null,
			values:
				option.values === undefined
					? null
					: Object.entries(option.values).map(([value, description]) => ({
							name: value,
							description: text(description, name, "values", value),
						})),
		})),
	};
};

/** What `Shape.resolve` set aside, said to the author of the config. */
const shapeNote = (note: ShapeNote): string => {
	switch (note._tag) {
		case "section-heading-missing":
			return `section "${note.id}" is left out: it has no heading with a letter or digit in it`;
		case "slug-collision":
			return `section "${note.id}": "${note.slug}" already names the section "${note.holder}", so it does not count here`;
		case "alias-empty":
			return `section "${note.id}": the alias "${note.alias}" is left out: it has no letter or digit in it`;
		case "order-entry-unknown":
			return `order names "${note.id}", which is no declared section`;
		case "order-entry-repeated":
			return `order names "${note.id}" more than once`;
	}
};

/**
 * The shape of the type `type` as the envelope lists it, `null` for a type with none. The headings and aliases a profile
 * wrote are cleaned as {@link scaffoldEntry} cleans its words. The aliases are the declared ones: `notes` says which of
 * them do not count.
 */
const shapeEntry = (type: string, config: OkfitConfig, prose: ProfileProse): ContextShape | null => {
	const declaration = config.types?.[type]?.shape;
	const declared = declaration === undefined || declaration === false ? undefined : declaration.sections;
	return Option.match(Shape.resolve(type, declaration), {
		onNone: () => null,
		onSome: (shape) => ({
			lead: shape.lead,
			extra_sections: shape.extraSections,
			order: shape.order,
			sections: shape.sections.map((section) => {
				const text = (value: string, key: "heading" | "aliases"): string =>
					isProfileProse(prose, "types", type, "shape", "sections", section.id, key) ? untrustedLine(value) : value;
				return {
					id: section.id,
					heading: text(section.heading, "heading"),
					aliases: (declared?.[section.id]?.aliases ?? []).map((alias) => text(alias, "aliases")),
					required: section.required,
					allow_empty: section.allowEmpty,
					contains: section.contains,
					min_links: section.minLinks,
					min_words: section.minWords ?? null,
					role: section.role ?? null,
				};
			}),
			notes: shape.notes.map((note) => untrustedLine(shapeNote(note))),
		}),
	});
};

/** The selected writing style as the envelope lists it, `undefined` for none. */
const styleEntry = (config: OkfitConfig): ContextStyle | undefined => {
	const style = Style.resolve(config);
	return style === undefined
		? undefined
		: {
				name: style.name,
				description: style.description === undefined ? null : untrustedLine(style.description),
				guidance: Style.guidance(style).map(untrustedLine),
			};
};

/** The core lint codes, as `codes` lists them: owned by core, at the severity the config gives them. */
const coreCodesOf = (config: OkfitConfig): ReadonlyArray<ContextCode> =>
	LintCode.literals.map((code) => {
		const info = OkfitConfig.lintCodeInfo(code);
		return {
			code,
			owner: "core",
			source: Profile.reportSource(code),
			default: info.default,
			severity: OkfitConfig.severityFor(config, code),
			description: info.description,
		};
	});

/**
 * Describes the profile of one bundle for `okfit context` and `describe_vocabulary`: its source, its codes and its plugins', and the origin,
 * scaffold and shape of each type of `config` (the merged config of the bundle) and the origin of each tag. Pure over the config
 * and the profile, as {@link describeChecks} is. `profileProse` (the bundle's `profileProse`) says which strings a profile
 * wrote and the project's files did not override: those, and the profile's own `version`, `description` and code
 * descriptions, are another author's text and come back as one plain line; the project's own strings stay as written.
 *
 * @public
 */
export const describeProfile = (input: {
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	/** The bundle's `composition` (its entry's): what its plugins add. Omit for a bundle that was resolved with none. */
	readonly composition?: Composition | undefined;
	readonly profileProse: ProfileProse;
	/** The bundle's `held` and `grant` (its entry's); absent, the profile is described as needing no grant. */
	readonly standing?: ProfileStanding;
	/** The project's `ResolvedProjectConfig.codeOwnerNote`; absent becomes `null` on the wire. */
	readonly codeOwnerNote?: string | undefined;
}): ProfileDescription => {
	const { config, profile, profileProse } = input;
	const standing = input.standing ?? NO_STANDING;
	const composition = compositionOf(input);
	const codes = [
		...coreCodesOf(config),
		...[...composition.codes].flatMap(([owner, declared]) =>
			Object.entries(declared).map(([local, declaration]) => {
				const code = Profile.qualify(owner, local);
				return {
					code,
					owner,
					source: Profile.reportSource(code),
					default: declaration.default,
					severity: OkfitConfig.severityFor(config, code, declared),
					description: untrustedLine(declaration.description),
				};
			}),
		),
	].toSorted((a, b) => byName(a.code, b.code));
	// What the types and tags were before the project's files: no layer declares one, so none takes part.
	const base = mergeConfig({ profile: composition.config });
	const scaffolds = scaffoldsOf(config, profile);
	const actor = config.actors?.agent;
	const types = new Map(
		Object.keys(config.types ?? {}).map((name) => {
			const scaffold = scaffolds[name];
			const entry =
				scaffold === undefined
					? { scaffold: null, scaffoldError: null, pending: [] }
					: Result.match(scaffold, {
							onSuccess: (definition) => ({
								scaffold: scaffoldEntry(definition, name, config, profileProse),
								scaffoldError: null,
								pending: Scaffold.pending(definition, actor === undefined ? {} : { actor }),
							}),
							onFailure: (failure) => ({
								scaffold: null,
								scaffoldError: untrustedLine(failure.message),
								pending: [],
							}),
						});
			return [
				name,
				{
					origin: originOf(base.types, config.types, name),
					...entry,
					shape: shapeEntry(name, config, profileProse),
				},
			] as const;
		}),
	);
	const tags = new Map(
		Object.keys(config.tags ?? {}).map((name) => [name, originOf(base.tags, config.tags, name)] as const),
	);
	return Option.match(profile, {
		onNone: () => ({
			source: null,
			codes,
			types,
			tags,
		}),
		onSome: (loaded): ProfileDescription => {
			const { version, description, contract } = loaded.manifest.profile;
			return {
				source: {
					origin: loaded.origin,
					name: loaded.name,
					version: version === undefined ? null : untrustedLine(version),
					description: description === undefined ? null : untrustedLine(description),
					contract,
					path: loaded.path ?? null,
					code_state: loaded.code,
					code_owner_note: input.codeOwnerNote ?? null,
					state: "committed",
					held: standing.held === undefined ? null : { reason: standing.held.reason, remedy: standing.held.remedy },
					grant:
						standing.grant === null
							? null
							: {
									state: standing.grant.state,
									at: standing.grant.at,
									digest_matches: standing.grant.digestMatches,
								},
				},
				codes,
				types,
				tags,
			};
		},
	});
};

/**
 * Build the envelope from the merged config. `types`/`tags` sort by `name`
 * with plain code-unit comparison, never locale-dependent — the same rule
 * `render/sort.ts`'s K-17 comparator and
 * `packages/profiles/src/SoftwareProject.ts:119`'s own sort use.
 *
 * @public
 */
export const contextEnvelope = (input: {
	readonly projectRoot: string;
	/** `null` for a config with no bundle of its own. */
	readonly bundleRoot: string | null;
	readonly configPath: string | null;
	readonly profile: string | null;
	readonly profileRequested: string | null;
	/** `null` for a config with no bundle of its own. */
	readonly indexPath: string | null;
	readonly indexExists: boolean;
	/** `runContext`'s `indexText` and `indexBytes`; the keys are omitted when absent. */
	readonly indexText?: string;
	readonly indexBytes?: number;
	/** `runContext`'s `indexUnreadable`; the key is omitted when absent. */
	readonly indexUnreadable?: true;
	readonly config: OkfitConfig;
	/** The running `@okfit/cli` version; absent (an MCP caller) becomes `null` on the wire. */
	readonly cliVersion?: string;
	/** Present only under `--trust`; absent becomes `null` on the wire. */
	readonly trust?: ContextTrust;
	/** `runContextSet`'s bundles; omitted from the envelope when absent. */
	readonly bundles?: ReadonlyArray<ContextBundle>;
	/** `runContextSet`'s checkouts; the key is omitted when there are none. */
	readonly checkouts?: ReadonlyArray<ContextCheckout>;
	/** `enclosingCheckout`'s answer; the key is omitted when absent. */
	readonly enclosing?: EnclosingCheckout;
	/** `BundleSet.sources`; omitted from the envelope when absent. */
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
	/** `describeChecks` for the bundle described; `[]` for an envelope that describes no loadable bundle. */
	readonly checks: ReadonlyArray<CheckStatusEntry>;
	/** `describeConfigStates` for the sources read; `[]` when the caller read none. */
	readonly configStates: ReadonlyArray<ConfigSourceState>;
	/**
	 * `describeProfile` for the bundle described. Absent, the bundle is described as having no profile: no source, no codes,
	 * and every type and tag the project's own.
	 */
	readonly profileDescription?: ProfileDescription;
	/** `securityStatus` for the set; the key is omitted when absent. */
	readonly security?: SecurityStatus;
}): ContextEnvelope => {
	const described =
		input.profileDescription ??
		describeProfile({ config: input.config, profile: Option.none(), profileProse: NO_PROFILE_PROSE });
	const style = styleEntry(input.config);
	return {
		schema: 1,
		config_schema_version: CONFIG_SCHEMA_VERSION,
		cli_version: input.cliVersion ?? null,
		project_root: input.projectRoot,
		bundle_root: input.bundleRoot,
		config_path: input.configPath,
		profile: input.profile,
		profile_requested: input.profileRequested,
		profile_source: described.source,
		index_path: input.indexPath,
		index_exists: input.indexExists,
		...(input.indexText === undefined ? {} : { index_text: input.indexText }),
		...(input.indexBytes === undefined ? {} : { index_bytes: input.indexBytes }),
		...(input.indexUnreadable === undefined ? {} : { index_unreadable: input.indexUnreadable }),
		actors: { agent: input.config.actors?.agent ?? null },
		types: Object.entries(input.config.types ?? {})
			.map(([name, decl]) => {
				const typeInfo = described.types.get(name);
				return {
					name,
					description: decl.description ?? null,
					guidance: decl.guidance ?? null,
					required: decl.required ?? null,
					require_verified: decl.require_verified ?? null,
					fields: Object.entries(decl.fields ?? {})
						.map(([fieldName, field]) => ({
							name: fieldName,
							description: field.description,
							kind: field.kind ?? null,
							values:
								field.values === undefined
									? null
									: Object.entries(field.values).map(([valueName, description]) => ({ name: valueName, description })),
						}))
						.toSorted((a, b) => byName(a.name, b.name)),
					origin: typeInfo?.origin ?? "project",
					scaffold: typeInfo?.scaffold ?? null,
					scaffold_error: typeInfo?.scaffoldError ?? null,
					pending: typeInfo?.pending ?? [],
					shape: typeInfo?.shape ?? null,
				};
			})
			.toSorted((a, b) => byName(a.name, b.name)),
		tags: Object.entries(input.config.tags ?? {})
			.map(([name, decl]) => ({
				name,
				description: decl.description ?? null,
				origin: described.tags.get(name) ?? "project",
			}))
			.toSorted((a, b) => byName(a.name, b.name)),
		...(style === undefined ? {} : { style }),
		markdown_rules: describeMarkdownRules(input.config),
		codes: described.codes.map((code) => ({ ...code })),
		trust: input.trust ?? null,
		...(input.bundles === undefined
			? {}
			: {
					bundles: input.bundles.map((bundle) => ({
						name: bundle.name,
						path: bundle.path,
						access: bundle.access,
						...(bundle.readOnlyBy === undefined ? {} : { read_only_by: [...bundle.readOnlyBy] }),
						state: bundle.state,
						...(bundle.reason === undefined ? {} : { reason: bundle.reason }),
						declared_in: bundle.declaredIn,
						...(bundle.private === true ? { private: true as const } : {}),
						description: bundle.description ?? null,
						purpose: bundle.purpose ?? null,
					})),
				}),
		...(input.checkouts === undefined || input.checkouts.length === 0
			? {}
			: {
					checkouts: input.checkouts.map((checkout) => ({
						name: checkout.name,
						repo: checkout.repo,
						path: checkout.path,
						kind: checkout.kind,
						managed: checkout.managed,
						access: checkout.access,
						state: checkout.state,
						declared_in: checkout.declaredIn,
						...(checkout.private === true ? { private: true as const } : {}),
						...(checkout.purpose === undefined ? {} : { purpose: checkout.purpose }),
						...(checkout.layout === undefined ? {} : { layout: checkout.layout }),
						...(checkout.startHere === undefined ? {} : { start_here: checkout.startHere }),
						...(checkout.noBundles === undefined ? {} : { no_bundles: checkout.noBundles }),
						...(checkout.bundles === undefined ? {} : { bundles: [...checkout.bundles] }),
						...(checkout.blocked === undefined ? {} : { blocked: checkout.blocked }),
						...(checkout.submit === undefined
							? {}
							: { submit: { ...checkout.submit, mismatches: [...checkout.submit.mismatches] } }),
					})),
				}),
		...(input.enclosing === undefined
			? {}
			: {
					enclosing_checkout: {
						name: input.enclosing.checkout,
						path: input.enclosing.path,
						access: input.enclosing.access,
						config: input.enclosing.config,
						...(input.enclosing.readOnlyBy === undefined ? {} : { read_only_by: { ...input.enclosing.readOnlyBy } }),
						read_only: input.enclosing.readOnly.map(({ name, path, config }) => ({ name, path, config })),
						own_config: input.enclosing.ownConfig,
						sources: [...input.enclosing.sources],
					},
				}),
		...(input.configSources === undefined ? {} : { config_sources: copyConfigSources(input.configSources) }),
		checks: input.checks.map((check) => ({
			...check,
			codes: [...check.codes],
			requires: [...check.requires],
			...(check.last_run === undefined ? {} : { last_run: { ...check.last_run } }),
		})),
		// A profile or plugin source is named by a path of its own directory, another party's words: it is cleaned as the MCP
		// cleans every path it prints (`UntrustedText.verbatim`). The other tiers' paths are the project's own and stay as read.
		config_states: input.configStates.map((state) =>
			state.tier === "profile" || state.tier === "plugin"
				? { ...state, path: UntrustedText.verbatim(state.path) }
				: { ...state },
		),
		...(input.security === undefined ? {} : { security: input.security }),
	};
};
