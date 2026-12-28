import type { AnyCheck, CheckStatus, OkfitConfig, ResolvedSeverity } from "@okfit/core";
import { Profile as CoreProfile, DiagnosticSeverity, severitiesOf } from "@okfit/core";
import { Option, Schema } from "effect";
import type { ConfigSourceInfo } from "../config/local.js";
import type { SourceState } from "../engine/configFiles.js";
import type { Composition } from "../plugins/compose.js";
import { compositionOf, declaredCodesFor } from "../plugins/compose.js";
import type { ProfileSourceNote } from "../profiles/external.js";
import type { LoadedProfile } from "../profiles/load.js";
import type { RuleModule } from "../profiles/ruleModule.js";
import { ruleChecksOf } from "../profiles/ruleModule.js";
import { untrustedLine } from "../render/plainLine.js";
import { ReportSource } from "../render/source.js";
import { secretsReason } from "../secrets/describe.js";
import type { SecretsPolicy } from "../secrets/policy.js";
import type { SecretsStatus } from "../secrets/scanner.js";
import { BUILTIN_CHECKS, withoutDisabled } from "./registry.js";
import { configuredScope, mountedSecretScope, scopesOf, stricterOf } from "./severity.js";

/**
 * When a check last ran for a bundle, as an engine that keeps results reports it: the age of its newest stored result
 * in whole seconds, measured on the engine's event clock (the `now` of the events it was given, never the wall clock),
 * and why that run was owed beyond its reads moving (a refresh request or the
 * answer of its refresh policy), `null` when it was owed for no such reason.
 *
 * @public
 */
export const CheckLastRun = Schema.Struct({
	age_seconds: Schema.Int,
	reason: Schema.NullOr(Schema.String),
});
/** @public */
export type CheckLastRun = typeof CheckLastRun.Type;

/**
 * Whether a check runs, and why not when it does not: the one list `okfit context` and `describe_vocabulary` answer from.
 * {@link (CheckStatusEntry:variable)} says what each means.
 *
 * @public
 */
export const CheckStatusName = Schema.Literals([
	"implemented",
	"planned",
	"unavailable",
	"disabled-by-config",
	"disabled-by-front-end",
	"profile-code-disallowed",
	"checkout-untrusted",
	"rule-code-disallowed",
	"rule-code-untrusted",
]);
/** @public */
export type CheckStatusName = typeof CheckStatusName.Type;

/**
 * One check as `okfit context` and `describe_vocabulary` list it: what it is (its id, where it comes from, how much it
 * looks at, the codes it may emit, memoized or opaque, the outside state it needs), the severity its codes resolve to
 * under the config, and whether it runs.
 *
 * `severity` is the one severity every code resolves to, `off` when every code is off, and `mixed` when the codes
 * resolve differently, or one of them does from file to file (an `[overrides.<id>]` sets it). A code with no lint entry
 * resolves to `error`, as a failed run reports it.
 *
 * `status` is `planned` for a check the registry declares and does not run yet (whatever the config says of its codes),
 * `unavailable` for one that cannot run, with the `reason` as one plain line (`reason` is present for this status and for
 * no other), `disabled-by-front-end` for one the front end switched off
 * by id, `disabled-by-config` for an implemented check whose codes are all `off`, and `implemented` otherwise. A check a
 * profile's manifest declares but whose code module was never loaded is listed with the reason: `profile-code-disallowed`
 * when profile code is off (`[profiles] allow_code` is not `true` in the project's config, or a config says `false`), `checkout-untrusted` when the
 * profile's checkout is not `trusted` in the project's config. A profile in either state loads its manifest and never its
 * code, so its declared checks are listed from the manifest with that status; a built-in profile is never in either.
 * A module of the project's own markdown rules (`[markdown.custom_rules.<id>]`) is one check, `markdown/<id>`. One that was
 * not imported is listed with no codes, since only its code knows them: `rule-code-disallowed` when code is off,
 * `rule-code-untrusted` when the grant, its checkout, its repository or a file's owner holds it, `disabled-by-config` when no
 * level can switch on a rule of it, and `unavailable`, with the reason, when it did not load.
 *
 * `last_run` is present only in what an engine that has run the check reports (`Engine.checkStatus`); `okfit context`
 * and `describe_vocabulary` start no engine and never carry it.
 *
 * @public
 */
export const CheckStatusEntry = Schema.Struct({
	id: Schema.String,
	source: ReportSource,
	scope: Schema.Literals(["document", "bundle", "set"]),
	codes: Schema.Array(Schema.String),
	kind: Schema.Literals(["memoized", "opaque"]),
	severity: Schema.Union([DiagnosticSeverity, Schema.Literals(["off", "mixed"])]),
	status: CheckStatusName,
	reason: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
	requires: Schema.Array(Schema.Literals(["git", "disk", "secrets"])),
	last_run: Schema.optionalKey(CheckLastRun),
}).check(
	Schema.makeFilter(
		(entry) =>
			(entry.status === "unavailable") === (entry.reason !== undefined) ||
			(entry.status === "unavailable"
				? 'Expected a reason for the status "unavailable"'
				: `Expected no reason for the status "${entry.status}"`),
	),
);
/** @public */
export type CheckStatusEntry = typeof CheckStatusEntry.Type;

/**
 * What {@link describeChecks} reads: the bundle's resolved config and profile, and the checks a front end switched off.
 *
 * @public
 */
export interface DescribeChecksInput {
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	/** The bundle's `BundleEntry.composition`: what its plugins add. Omit for a bundle that was resolved with none. */
	readonly composition?: Composition | undefined;
	/** The ids of the checks the front end switched off (`EngineOptions.disabledChecks`). An id that is no registered check disables nothing; the engine logs one warning naming it. */
	readonly disabledChecks?: ReadonlySet<string> | undefined;
	/** The bundle's `BundleEntry.secretsPolicy`: what the mounting project says of `secret-detected` in it. */
	readonly secretsPolicy?: SecretsPolicy | undefined;
	/** The bundle's `BundleEntry.ruleModules`: the project's own markdown rules, one check per module. */
	readonly ruleModules?: ReadonlyArray<RuleModule> | undefined;
	/** Whether the bundle is checked for secrets (`describeSecrets`, or an engine's own); one that is not lists the check as `unavailable`. */
	readonly secrets?: SecretsStatus | undefined;
}

/**
 * Every severity one code resolves to under the config, its base one and each override's. The base: a core lint code
 * reads its `[lint]` key; a core-owned family's code its `[lint.<family>]` key, else that table's `default`, else the code's own default (`off` for all but okfit's own rules);
 * a profile's code its `[lint.<namespace>]` key, else the default the profile's manifest declares for it (`error` when it
 * declares none); any other code is an `error`.
 */
const severitiesOfCode = (
	config: OkfitConfig,
	code: string,
	composition: Composition,
	secretsPolicy: SecretsPolicy | undefined,
): ReadonlyArray<ResolvedSeverity> => {
	const scoped = configuredScope(config, code, declaredCodesFor(composition, code));
	if (scoped === undefined) return ["error"];
	if (code !== "secret-detected" || secretsPolicy === undefined) return severitiesOf(scoped);
	// A mounted bundle's level for a secret is the project's, joined with its own when it is trusted.
	const [first = [], ...rest] = scopesOf(mountedSecretScope(secretsPolicy, "", { ...scoped, prefix: "" })).map(
		(scope) => severitiesOf(scope),
	);
	return rest.reduce<ReadonlyArray<ResolvedSeverity>>(
		(held, next) => held.flatMap((a) => next.map((b) => stricterOf(a, b))),
		first,
	);
};

/** The one severity every one of `codes` has in every file, or `mixed`. */
const severityOfCodes = (
	config: OkfitConfig,
	codes: ReadonlyArray<string>,
	composition: Composition,
	secretsPolicy?: SecretsPolicy | undefined,
): CheckStatusEntry["severity"] => {
	const resolved = new Set(codes.flatMap((code) => severitiesOfCode(config, code, composition, secretsPolicy)));
	const [only] = resolved;
	return resolved.size === 1 && only !== undefined ? only : "mixed";
};

/**
 * The checks a profile's manifest declares when its code module was never loaded (`disallowed` or `untrusted`), one entry
 * each in the manifest's order, with the declaration the manifest gives and the reason it does not run. Empty for a profile
 * whose code ran, or that has none.
 */
const unloadedChecksOf = (
	config: OkfitConfig,
	profile: Option.Option<LoadedProfile>,
): ReadonlyArray<CheckStatusEntry> =>
	Option.match(profile, {
		onNone: () => [],
		onSome: ({ manifest, code }) =>
			code !== "disallowed" && code !== "untrusted"
				? []
				: Object.entries(manifest.checks ?? {}).map(([local, declaration]): CheckStatusEntry => {
						const codes = CoreProfile.resolveCodes(manifest, declaration.codes);
						return {
							id: CoreProfile.qualify(manifest.profile.name, local),
							source: "profile",
							scope: declaration.scope,
							codes: [...codes],
							kind: declaration.kind,
							severity: severityOfCodes(config, codes, compositionOf({ profile })),
							status: code === "disallowed" ? "profile-code-disallowed" : "checkout-untrusted",
							requires: [...(declaration.requires ?? [])],
						};
					}),
	});

/** The modules of markdown rules with no rule in force, one entry each: which codes one has is not known without its code. */
const unloadedRulesOf = (modules: ReadonlyArray<RuleModule> | undefined): ReadonlyArray<CheckStatusEntry> =>
	(modules ?? []).flatMap(({ id, state, rules, refusal }): ReadonlyArray<CheckStatusEntry> => {
		if (rules !== undefined || state === "loaded") return [];
		return [
			{
				id: `markdown/${id}`,
				source: "markdown",
				scope: "document",
				codes: [],
				kind: "memoized",
				severity: "off",
				...(state === "unloadable"
					? { status: "unavailable" as const, reason: untrustedLine(refusal ?? "the module did not load") }
					: { status: UNLOADED_RULES[state] }),
				requires: [],
			},
		];
	});

/** The status of a module that was not imported. */
const UNLOADED_RULES = {
	off: "disabled-by-config",
	disallowed: "rule-code-disallowed",
	untrusted: "rule-code-untrusted",
} as const satisfies Record<"off" | "disallowed" | "untrusted", CheckStatusName>;

/** What a check's own (marked) status and the severity of its codes come to. Config switches off only a check that would run. */
const statusOf = (
	status: CheckStatus,
	severity: CheckStatusEntry["severity"],
): Pick<CheckStatusEntry, "status" | "reason"> =>
	typeof status === "object"
		? { status: "unavailable", reason: untrustedLine(status.unavailable) }
		: { status: status === "implemented" && severity === "off" ? "disabled-by-config" : status };

/**
 * The checks `checks` and the profile's own describe, in registration order, over `input`. `describeChecks` over the
 * built-in registry; the engine's own tests (and `Engine.checkStatus`) pass the registry the engine runs.
 *
 * @internal
 */
export const describeChecksOver = (
	checks: ReadonlyArray<AnyCheck>,
	input: DescribeChecksInput,
): ReadonlyArray<CheckStatusEntry> => {
	const composition = compositionOf(input);
	// The runner's own marking, so a check a front end switched off is listed as the runner treats it.
	const marked = withoutDisabled(
		[...checks, ...composition.checks, ...ruleChecksOf(input.ruleModules, "")],
		input.disabledChecks,
	);
	const entries = marked.map((check): CheckStatusEntry => {
		const severity = severityOfCodes(input.config, check.codes, composition, input.secretsPolicy);
		const unchecked =
			input.secrets?._tag === "NotChecked" &&
			check.status === "implemented" &&
			severity !== "off" &&
			check.requires?.includes("secrets") === true
				? { unavailable: secretsReason(input.secrets) }
				: undefined;
		return {
			id: check.id,
			source: check.source,
			scope: check.scope,
			codes: [...check.codes],
			kind: check.kind,
			severity,
			...statusOf(unchecked ?? check.status, severity),
			requires: [...(check.requires ?? [])],
		};
	});
	return [...entries, ...unloadedChecksOf(input.config, input.profile), ...unloadedRulesOf(input.ruleModules)];
};

/**
 * Every check a bundle's engine registers (the built-in ones, then its profile's) with its resolved severity and whether
 * it runs, in registry order. Pure over the config and the profile: it reads no file, loads no bundle and starts no
 * engine, so `okfit context` and `describe_vocabulary` can answer it on every call.
 *
 * A finding of the set step that is no registered check (`config-local-tracked`, `private-concept-named` and `checkout-unsettled`, which the
 * language server also switches off) has no entry here, whatever `disabledChecks` holds.
 *
 * @public
 */
export const describeChecks = (input: DescribeChecksInput): ReadonlyArray<CheckStatusEntry> =>
	describeChecksOver(BUILTIN_CHECKS, input);

/**
 * One config source and whether the engine holds its text: `committed` (its values are in force) or `rejected`, with
 * the reason (the text that failed, one plain line). `tier` is the source's tier (`project`, `local`, `user`,
 * `system`) or, for a rejected file no source names, the role of its record (`bundle` for a mounted bundle's own config).
 *
 * @public
 */
export const ConfigSourceState = Schema.Struct({
	path: Schema.String,
	tier: Schema.String,
	state: Schema.Literals(["committed", "rejected"]),
	reason: Schema.NullOr(Schema.String),
});
/** @public */
export type ConfigSourceState = typeof ConfigSourceState.Type;

/**
 * The state of each config source a command read. Every source of `sources` is `committed`, because a command that
 * reads a rejected config fails today and so never gets here; `recorded` (`Engine.sources()`, an engine that tolerates
 * a rejected file and keeps the last good value in force) turns a source it holds a rejection for into `rejected`, and
 * adds a rejected file that no source names. A rejection's message quotes the file, so the reason passes through the
 * plain-line filter and the 500 character cap. `profiles` (the notes of what a resolution read of each external profile)
 * adds one whose current text was refused as a `rejected` source of tier `profile`, or `plugin` for a plugin's module, with no engine needed.
 *
 * @public
 */
export const describeConfigStates = (
	sources: ReadonlyArray<ConfigSourceInfo>,
	recorded: ReadonlyArray<SourceState> = [],
	profiles: ReadonlyArray<ProfileSourceNote> = [],
): ReadonlyArray<ConfigSourceState> => {
	const rejections = new Map(
		recorded.flatMap((state) =>
			state.kind === "config" && Option.isSome(state.rejection) ? [[state.path, state.rejection.value] as const] : [],
		),
	);
	const state = (path: string, tier: string): ConfigSourceState => {
		const rejection = rejections.get(path);
		return rejection === undefined
			? { path, tier, state: "committed", reason: null }
			: { path, tier, state: "rejected", reason: untrustedLine(rejection.message) };
	};
	const named = new Set(sources.map((source) => source.path));
	const listed = sources.map((source) => state(source.path, source.tier));
	// A rejected file no source names (a mounted bundle's own config): its tier is the role of its record.
	const unnamed = [...rejections].flatMap(([path, rejection]) =>
		named.has(path) ? [] : [state(path, rejection.role)],
	);
	// A profile a resolution read and refused (its manifest, or its module that was not imported) is a source of tier
	// `profile` that is `rejected`, though no engine ran: the refusal is the resolution's own, kept as one plain line.
	const refused = new Map(
		profiles.flatMap((note) => (note.refusal === undefined ? [] : [[note.manifest, note] as const])),
	);
	const profile = [...refused].flatMap(([path, { refusal = "", role }]) =>
		named.has(path) || rejections.has(path)
			? []
			: [
					{
						path,
						tier: role === "plugin" ? "plugin" : "profile",
						state: "rejected" as const,
						reason: untrustedLine(refusal),
					},
				],
	);
	return [...listed, ...unnamed, ...profile];
};
