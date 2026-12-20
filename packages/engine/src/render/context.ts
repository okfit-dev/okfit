import type { Access, OkfitConfig } from "@okfit/core";
import { CONFIG_SCHEMA_VERSION } from "@okfit/core";
import { Schema } from "effect";
import { CheckStatusEntry, ConfigSourceState } from "../checks/status.js";
import type { ContextBundle, ContextCheckout } from "../config/contextBundles.js";
import type { BundleState } from "../config/set.js";
import { JsonConfigSource, SetDiagnosticsField, copyConfigSources } from "./json.js";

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
});
/** @public */
export type ContextType = typeof ContextType.Type;

/** One `tags[]` entry (M-15). @public */
export const ContextTag = Schema.Struct({
	name: Schema.String,
	description: Schema.NullOr(Schema.String),
});
/** @public */
export type ContextTag = typeof ContextTag.Type;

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
	state: Schema.Literals(["present", "not-mounted", "invalid"] satisfies ReadonlyArray<BundleState>),
	declared_in: Schema.Literals(["project", "local"]),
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
	purpose: Schema.optionalKey(Schema.String),
	layout: Schema.optionalKey(Schema.String),
	start_here: Schema.optionalKey(Schema.String),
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
	trust: Schema.NullOr(ContextTrust),
	/** Every declared bundle, in declaration order. Present only when the caller read a bundle set. */
	bundles: Schema.optionalKey(Schema.Array(ContextBundleEnvelope)),
	/** Every declared checkout, in declaration order. Omitted (never an empty array) when the config declares none. */
	checkouts: Schema.optionalKey(Schema.Array(ContextCheckoutEnvelope)),
	/** The config files that were loaded. Present only when the caller read a bundle set. */
	config_sources: Schema.optionalKey(Schema.Array(JsonConfigSource)),
	/**
	 * Every check the described bundle's engine registers, in registry order, with its resolved severity and whether it
	 * runs. Empty when the envelope describes no loadable bundle (a set with no bundle of its own, or an invalid one).
	 */
	checks: Schema.Array(CheckStatusEntry),
	/** The state of every config source the command read; a source is `rejected` only where the caller tolerates a rejected file. */
	config_states: Schema.Array(ConfigSourceState),
});
/** @public */
export type ContextEnvelope = typeof ContextEnvelope.Type;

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
	/** `BundleSet.sources`; omitted from the envelope when absent. */
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
	/** `describeChecks` for the bundle described; `[]` for an envelope that describes no loadable bundle. */
	readonly checks: ReadonlyArray<CheckStatusEntry>;
	/** `describeConfigStates` for the sources read; `[]` when the caller read none. */
	readonly configStates: ReadonlyArray<ConfigSourceState>;
}): ContextEnvelope => ({
	schema: 1,
	config_schema_version: CONFIG_SCHEMA_VERSION,
	cli_version: input.cliVersion ?? null,
	project_root: input.projectRoot,
	bundle_root: input.bundleRoot,
	config_path: input.configPath,
	profile: input.profile,
	profile_requested: input.profileRequested,
	index_path: input.indexPath,
	index_exists: input.indexExists,
	...(input.indexText === undefined ? {} : { index_text: input.indexText }),
	...(input.indexBytes === undefined ? {} : { index_bytes: input.indexBytes }),
	...(input.indexUnreadable === undefined ? {} : { index_unreadable: input.indexUnreadable }),
	actors: { agent: input.config.actors?.agent ?? null },
	types: Object.entries(input.config.types ?? {})
		.map(([name, decl]) => ({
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
				.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
		}))
		.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
	tags: Object.entries(input.config.tags ?? {})
		.map(([name, decl]) => ({ name, description: decl.description ?? null }))
		.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
	trust: input.trust ?? null,
	...(input.bundles === undefined
		? {}
		: {
				bundles: input.bundles.map((bundle) => ({
					name: bundle.name,
					path: bundle.path,
					access: bundle.access,
					state: bundle.state,
					declared_in: bundle.declaredIn,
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
					...(checkout.purpose === undefined ? {} : { purpose: checkout.purpose }),
					...(checkout.layout === undefined ? {} : { layout: checkout.layout }),
					...(checkout.startHere === undefined ? {} : { start_here: checkout.startHere }),
					...(checkout.bundles === undefined ? {} : { bundles: [...checkout.bundles] }),
					...(checkout.blocked === undefined ? {} : { blocked: checkout.blocked }),
					...(checkout.submit === undefined
						? {}
						: { submit: { ...checkout.submit, mismatches: [...checkout.submit.mismatches] } }),
				})),
			}),
	...(input.configSources === undefined ? {} : { config_sources: copyConfigSources(input.configSources) }),
	checks: input.checks.map((check) => ({
		...check,
		codes: [...check.codes],
		requires: [...check.requires],
		...(check.last_run === undefined ? {} : { last_run: { ...check.last_run } }),
	})),
	config_states: input.configStates.map((state) => ({ ...state })),
});
