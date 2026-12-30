import { Access, DiagnosticRange, DiagnosticSeverity } from "@okfit/core";
import { Runtime, Schema } from "effect";
import type { BundleState } from "../config/set.js";
import { describeFailure } from "../failureText.js";
import type { MigrationCode, MigrationFixKind } from "../migrate/findings.js";
import { RepositoryConfigRefusedError } from "../provenance/RepositoryGit.js";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";
import { tally } from "./exit.js";
import type { RenderedDiagnostic } from "./sort.js";
import { sort } from "./sort.js";
import { ReportSource } from "./source.js";

const FixKind = Schema.Literals(["okf-version", "root-relative-path"] satisfies ReadonlyArray<MigrationFixKind>);

/** One entry of the `diagnostics` array (K-21). @public */
export const JsonDiagnostic = Schema.Struct({
	source: ReportSource,
	file: Schema.String,
	code: Schema.String,
	severity: DiagnosticSeverity,
	message: Schema.String,
	range: Schema.optionalKey(DiagnosticRange),
	fix: Schema.optionalKey(FixKind),
	/** The bundle the finding is in; absent for a finding that belongs to no bundle (a set-level one). */
	bundle: Schema.optionalKey(Schema.String),
});
/** @public */
export type JsonDiagnostic = typeof JsonDiagnostic.Type;

/**
 * Whether a bundle of the run was checked for secrets. When `checked` is `false` a scan it needs could not run, so
 * a report with no `secret-detected` finding is not a clean one; `reason` says why, and `config_path` names the Betterleaks config that was refused,
 * relative to the project root.
 *
 * @public
 */
export const JsonSecrets = Schema.Struct({
	checked: Schema.Boolean,
	reason: Schema.NullOr(Schema.String),
	config_path: Schema.NullOr(Schema.String),
});
/** @public */
export type JsonSecrets = typeof JsonSecrets.Type;

/**
 * How many findings of each severity a run left out of its report: see `uncounted` of {@link JsonBundle}.
 *
 * @public
 */
export const JsonUncounted = Schema.Struct({
	errors: Schema.Number,
	warnings: Schema.Number,
	info: Schema.Number,
	/** What reads differently under the `--target` version, which is no finding of the bundle; absent for none. */
	migration_findings: Schema.optionalKey(Schema.Number),
});
/** @public */
export type JsonUncounted = typeof JsonUncounted.Type;

/**
 * One entry of the `bundles` array: a bundle of the run and what is known of it. `path` is the bundle root relative to
 * the project root, with forward slashes. `state` is `present`, `not-mounted` (declared, nothing there) or `invalid`
 * (its own config does not parse); for the last two `concepts` is `0` and `okf_version` and `profile` are `null`.
 * `declared_in` is `project` for the project's `okfit.toml` and `local` for the git-ignored `okfit.local.toml`.
 *
 * @public
 */
export const JsonBundle = Schema.Struct({
	name: Schema.String,
	path: Schema.String,
	access: Access,
	state: Schema.Literals(["present", "not-mounted", "invalid"] satisfies ReadonlyArray<BundleState>),
	declared_in: Schema.Literals(["project", "local"]),
	concepts: Schema.Number,
	okf_version: Schema.NullOr(Schema.String),
	profile: Schema.NullOr(Schema.String),
	/** Why the bundle is `not-mounted`, or why a present code repository's one was not checked, as one clause; absent otherwise. */
	reason: Schema.optionalKey(Schema.String),
	/**
	 * What a run over the set found in a mounted code repository's own bundle and does not count: these findings are not in
	 * `diagnostics`, `summary` or `exit_code`. Absent for every other bundle, and when the run was asked about this one.
	 */
	uncounted: Schema.optionalKey(JsonUncounted),
	/** Absent for a bundle that did not run, and for one whose config turns the check off. */
	secrets: Schema.optionalKey(JsonSecrets),
});
/** @public */
export type JsonBundle = typeof JsonBundle.Type;

/**
 * One entry of the `config_sources` array: a config file that was loaded, and its tier (`project`, `local`, `user` or
 * `system`), so a result that differs from CI can be explained.
 *
 * @public
 */
export const JsonConfigSource = Schema.Struct({ path: Schema.String, tier: Schema.String });
/** @public */
export type JsonConfigSource = typeof JsonConfigSource.Type;

/**
 * The `config_sources` array of an envelope: a fresh copy of each entry carrying only `path` and `tier`.
 *
 * @internal
 */
export const copyConfigSources = (sources: ReadonlyArray<JsonConfigSource>): Array<JsonConfigSource> =>
	sources.map(({ path, tier }) => ({ path, tier }));

/** @public */
export const JsonSummary = Schema.Struct({
	conformance_errors: Schema.Number,
	lint_errors: Schema.Number,
	lint_warnings: Schema.Number,
	lint_info: Schema.Number,
	profile_errors: Schema.Number,
	migration_findings: Schema.Number,
	concepts: Schema.Number,
});
/** @public */
export type JsonSummary = typeof JsonSummary.Type;

const FixesBody = {
	applied: Schema.Array(
		Schema.Struct({
			/** The bundle the file is in; set only on the top-level keys of a run over several bundles. */
			bundle: Schema.optionalKey(Schema.String),
			path: Schema.String,
			fixes: Schema.Array(FixKind),
		}),
	),
	refused: Schema.Array(
		Schema.Struct({
			/** The bundle the file is in; set only on the top-level keys of a run over several bundles. */
			bundle: Schema.optionalKey(Schema.String),
			file: Schema.String,
			code: Schema.Literals([
				"okf-version-undeclared",
				"okf-version-older",
				"okf-version-unparsable",
				"root-relative-path",
				"computation-locator",
				"markdown-links-out",
			] satisfies ReadonlyArray<MigrationCode>),
			reason: Schema.String,
		}),
	),
	drifts: Schema.Array(Schema.String),
	dry_run: Schema.Boolean,
};

/**
 * What `validate --target --fix` did: the files written (`applied`, each with the fix kinds it carried), each fix it
 * refused with its reason, the ids whose integrity drifted, and whether nothing was written (`dry_run`).
 *
 * @remarks
 * A run that covered several bundles also carries `by_bundle`: one entry per bundle the run covered for fixing (a
 * bundle with no edit has one too), in set order, each with that bundle's own four keys. `by_bundle` is authoritative:
 * the top-level `applied` and `refused` are the concatenation over the bundles that were fixed, each item naming its
 * `bundle` (a path is relative to that bundle), and the top-level `drifts` is empty (an id is bare, so only an entry's
 * own `drifts` says which bundle it is in). An entry carries `failed` when the bundle's write failed (`message` is one
 * clean line, `exit_code` the code that failure exits with, `written` the files already written, which nothing rolls
 * back), or `skipped: "read-only"` when the run left a read-only bundle alone. The envelope's own `exit_code` stays the
 * report's `0 | 1 | 2`; the process exit is the highest code of any bundle. A run over one bundle has no `by_bundle` and
 * its items have no `bundle`.
 *
 * @public
 */
export const JsonFixes = Schema.Struct({
	...FixesBody,
	by_bundle: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				bundle: Schema.String,
				...FixesBody,
				failed: Schema.optionalKey(
					Schema.Struct({ message: Schema.String, exit_code: Schema.Number, written: Schema.Array(Schema.String) }),
				),
				skipped: Schema.optionalKey(Schema.Literal("read-only")),
			}),
		),
	),
});
/** @public */
export type JsonFixes = typeof JsonFixes.Type;

/**
 * What `okfit lint --fix` did, or with `dry_run` would do: one entry per bundle the run covered for fixing, in set order.
 *
 * @remarks
 * `applied` lists each file that was changed with the codes whose fixes changed it. `refused` lists the files a fix
 * would change that were not written, each with its reason. `drifts` holds the ids of the concepts whose verification the
 * edits ended. `settled` is `false` when the fixes were still changing each other after the last round. An entry carries
 * `failed` when the bundle could not be fixed (`written` names the files already written, which nothing rolls back), or
 * `skipped: "read-only"` when the run left it alone. The envelope's `exit_code` and `diagnostics` are of what remains.
 *
 * @public
 */
export const JsonLintFixes = Schema.Struct({
	dry_run: Schema.Boolean,
	bundles: Schema.Array(
		Schema.Struct({
			bundle: Schema.String,
			applied: Schema.Array(Schema.Struct({ path: Schema.String, codes: Schema.Array(Schema.String) })),
			refused: Schema.Array(
				Schema.Struct({ file: Schema.String, codes: Schema.Array(Schema.String), reason: Schema.String }),
			),
			drifts: Schema.Array(Schema.String),
			settled: Schema.Boolean,
			failed: Schema.optionalKey(
				Schema.Struct({ message: Schema.String, exit_code: Schema.Number, written: Schema.Array(Schema.String) }),
			),
			skipped: Schema.optionalKey(Schema.Literal("read-only")),
		}),
	),
	/** What was done in the files outside every bundle; present only when the run took some in. Paths are the project root's. `failed` as for a bundle. */
	outside: Schema.optionalKey(
		Schema.Struct({
			applied: Schema.Array(Schema.Struct({ path: Schema.String, codes: Schema.Array(Schema.String) })),
			refused: Schema.Array(
				Schema.Struct({ file: Schema.String, codes: Schema.Array(Schema.String), reason: Schema.String }),
			),
			settled: Schema.Boolean,
			failed: Schema.optionalKey(
				Schema.Struct({ message: Schema.String, exit_code: Schema.Number, written: Schema.Array(Schema.String) }),
			),
		}),
	),
});
/** @public */
export type JsonLintFixes = typeof JsonLintFixes.Type;

/**
 * The files outside every bundle that `okfit lint` covered (`[markdown] files`): how many were linted, and each one that
 * was not, relative to the project root. Their findings are in `diagnostics`, with no `bundle`.
 *
 * @public
 */
export const JsonRepository = Schema.Struct({
	files: Schema.Number,
	unread: Schema.Array(Schema.Struct({ file: Schema.String, reason: Schema.String })),
});
/** @public */
export type JsonRepository = typeof JsonRepository.Type;

/**
 * K-21's success envelope, snake_case. `exit_code` is `0 | 1 | 2` only: an
 * infrastructure failure never produces this envelope, it produces the
 * `JsonErrorEnvelope` (K-22). `okfit_version` and `producer` identify the
 * PACKAGE that produced the report (J-2), so the CLI and the MCP server
 * legitimately report different numbers over one bundle without that
 * reading as drift (okfit #75); `engine_version` and `okf_version` are the
 * pair that determines the report's content and the pair a reader should
 * actually compare across two producers. `okf_version` is the version the
 * bundle's root index declares, `null` when it declares none. `distribution` names the
 * meta-package the bins were installed through (`@okfit/plugin`), or `null`
 * for a direct install of `@okfit/cli`/`@okfit/mcp` (okfit #137).
 *
 * @public
 */
export const JsonEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	producer: Schema.String,
	distribution: DistributionField,
	okf_version: Schema.NullOr(Schema.String),
	root: Schema.String,
	profile: Schema.NullOr(Schema.String),
	/** Every bundle of the run, in order. Absent from an envelope built without a bundle set. */
	bundles: Schema.optionalKey(Schema.Array(JsonBundle)),
	/** The config files that were loaded. Absent from an envelope built without a bundle set. */
	config_sources: Schema.optionalKey(Schema.Array(JsonConfigSource)),
	exit_code: Schema.Literals([0, 1, 2]),
	target: Schema.optionalKey(Schema.String),
	fixes: Schema.optionalKey(JsonFixes),
	/** Present only for `okfit lint --fix`. */
	lint_fixes: Schema.optionalKey(JsonLintFixes),
	/** Present only when the run took in files outside every bundle. */
	outside: Schema.optionalKey(JsonRepository),
	summary: JsonSummary,
	diagnostics: Schema.Array(JsonDiagnostic),
});
/** @public */
export type JsonEnvelope = typeof JsonEnvelope.Type;

/**
 * K-22's envelope: the ONLY thing stdout carries under `--format json` on an
 * infrastructure failure. `exit_code` is `3` for most errors, or `64` for the
 * usage-tier errors (`VerifySelectionError` and the like) that carry
 * their own `[Runtime.errorExitCode]`.
 *
 * @public
 */
export const JsonErrorEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	exit_code: Schema.Literals([1, 3, 64]),
	error: Schema.Struct({ tag: Schema.String, message: Schema.String }),
});
/** @public */
export type JsonErrorEnvelope = typeof JsonErrorEnvelope.Type;

/**
 * A set command's envelope key for the findings of the set itself (a checkout whose root config does not parse, a
 * hostile nested checkout): `diagnostics` with no `bundle` field, present only when the set has some, so a
 * single-bundle envelope is unchanged.
 *
 * @public
 */
export const SetDiagnosticsField = Schema.optionalKey(Schema.Array(JsonDiagnostic));

/**
 * The `diagnostics` key for `findings`, sorted as `validate` sorts them, or nothing when there are none.
 *
 * @public
 */
export const setDiagnostics = (
	findings: ReadonlyArray<RenderedDiagnostic>,
): { readonly diagnostics?: ReadonlyArray<JsonDiagnostic> } =>
	findings.length === 0 ? {} : { diagnostics: sort(findings).map(toJsonDiagnostic) };

const toJsonDiagnostic = (d: RenderedDiagnostic): JsonDiagnostic => ({
	source: d.source,
	file: d.file,
	code: d.code,
	severity: d.severity,
	message: d.message,
	// exactOptionalPropertyTypes: omit the key rather than set it to undefined (CORE/internal/lintRules.ts:40).
	...(d.range === undefined ? {} : { range: d.range }),
	...(d.fix === undefined ? {} : { fix: d.fix }),
	...(d.bundle === undefined ? {} : { bundle: d.bundle }),
});

/**
 * Build the success envelope. `diagnostics` is sorted here with the same
 * `sort` the human renderer uses (K-21's "diagnostics are in the K-17
 * order"); `range` passes through as core computed it, zero-based.
 *
 * The value returned is in `Type` form (its `range`s are `DiagnosticRange`
 * instances). What stdout carries is `Schema.encodeSync(JsonEnvelope)` of it,
 * `JSON.stringify`-ed — one document, no trailing text.
 *
 * @public
 */
export const json = (input: {
	readonly okfitVersion: string;
	readonly producer: string;
	readonly okfVersion: string | null;
	readonly root: string;
	readonly profile: string | null;
	/** The bundles of the run (`collectSet`'s); omitted from the envelope when absent. */
	readonly bundles?: ReadonlyArray<JsonBundle>;
	/** The config files that were loaded (`BundleSet.sources`); omitted from the envelope when absent. */
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
	readonly exitCode: 0 | 1 | 2;
	readonly concepts: number;
	readonly diagnostics: ReadonlyArray<RenderedDiagnostic>;
	readonly distribution?: Distribution;
	/** The `--target` version the report was read against; omitted from the envelope when absent. */
	readonly target?: string;
	/** What `--fix` did; omitted from the envelope when absent (no `--fix`). */
	readonly fixes?: JsonFixes;
	/** What `lint --fix` did; omitted from the envelope when absent. */
	readonly lintFixes?: JsonLintFixes;
	/** The files outside every bundle the run covered; omitted from the envelope when absent. */
	readonly outside?: JsonRepository;
}): JsonEnvelope => {
	const t = tally(input.diagnostics);
	return {
		schema: 1,
		okfit_version: input.okfitVersion,
		engine_version: ENGINE_VERSION,
		producer: input.producer,
		distribution: input.distribution ?? null,
		okf_version: input.okfVersion,
		root: input.root,
		profile: input.profile,
		...(input.bundles === undefined ? {} : { bundles: input.bundles }),
		...(input.configSources === undefined ? {} : { config_sources: copyConfigSources(input.configSources) }),
		exit_code: input.exitCode,
		...(input.target === undefined ? {} : { target: input.target }),
		...(input.fixes === undefined ? {} : { fixes: input.fixes }),
		...(input.lintFixes === undefined ? {} : { lint_fixes: input.lintFixes }),
		...(input.outside === undefined ? {} : { outside: input.outside }),
		summary: {
			conformance_errors: t.conformanceErrors,
			lint_errors: t.lintErrors,
			lint_warnings: t.lintWarnings,
			lint_info: t.lintInfo,
			profile_errors: t.profileErrors,
			migration_findings: input.diagnostics.filter((d) => d.source === "migrate").length,
			concepts: input.concepts,
		},
		diagnostics: sort(input.diagnostics).map(toJsonDiagnostic),
	};
};

/** The error's `_tag` when it has one, else its constructor name; `"UnknownError"` for a non-object value. */
const tagOf = (error: unknown): string => {
	if (typeof error !== "object" || error === null) return "UnknownError";
	const tag = (error as { readonly _tag?: unknown })._tag;
	if (typeof tag === "string") return tag;
	return error.constructor?.name ?? "UnknownError";
};

/**
 * The `[Runtime.errorExitCode]` marker's value when it is present and is one
 * of the three exit codes the JSON error envelope can carry (`1` for a git failure, `3`, `64`); `3` otherwise
 * (the envelope's own default, distinct from `Runtime.getErrorExitCode`'s
 * process-level default of `1`).
 */
const exitCodeOf = (error: unknown): 1 | 3 | 64 => {
	if (typeof error === "object" && error !== null && Runtime.errorExitCode in error) {
		const code = (error as Record<PropertyKey, unknown>)[Runtime.errorExitCode];
		if (code === 64) return 64;
		if (code === 1) return 1;
	}
	return 3;
};

/** K-22. `tag` is the error's `_tag` when it has one, else its constructor name. @public */
export const jsonError = (error: unknown, okfitVersion: string, distribution?: Distribution): JsonErrorEnvelope => ({
	schema: 1,
	okfit_version: okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: distribution ?? null,
	exit_code: exitCodeOf(error),
	error: { tag: tagOf(error), message: describeFailure(asRedactedRefusal(error)) },
});

/**
 * A raw kit refusal for a repository's own config (`GitCommandError`, `reason: "repository-config"`) as okfit's
 * `RepositoryConfigRefusedError`, whose message names the keys redacted and never repeats the kit's text; any other
 * error unchanged.
 */
const asRedactedRefusal = (error: unknown): unknown => RepositoryConfigRefusedError.fromKit(error) ?? error;
