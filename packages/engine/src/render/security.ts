import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import type { Access } from "@okfit/core";
import type { Scope } from "effect";
import { Context, Effect, FileSystem, Option, Path, Schema } from "effect";
import { localConfigPath } from "../config/local.js";
import { trackingOf } from "../config/localTracked.js";
import type { ResolvedProjectConfig } from "../config/resolve.js";
import type { BundleEntry, BundleSet, BundleState } from "../config/set.js";
import { HeldReason } from "../grants/held.js";
import type { SecretsConfig } from "../secrets/config.js";
import { findSecretsConfig } from "../secrets/config.js";
import type { AskSecrets } from "../secrets/describe.js";
import { secretsOff, secretsReason } from "../secrets/describe.js";
import { rulesOf } from "../secrets/scanner.js";

/**
 * Whether a run would check the bundles for secrets, over every present one: `running`, all of them; `partial`, some;
 * `unavailable`, none, and `reason` is the first one's; `off`, none, because every config turns the check off; `none`, there
 * is no bundle to check. Which bundle is not checked, and why, is each bundle's own `secrets`. `config` is the project's
 * Betterleaks config, relative to its root, when a bundle is to be checked by it, whether or not it could be used; `null` is
 * the built-in rules, or no bundle to check.
 *
 * @public
 */
export const SecuritySecrets = Schema.Struct({
	state: Schema.Literals(["running", "partial", "unavailable", "off", "none"]),
	reason: Schema.NullOr(Schema.String),
	config: Schema.NullOr(Schema.String),
});
/** @public */
export type SecuritySecrets = typeof SecuritySecrets.Type;

/**
 * Whether the code of a profile named by path or package may run in this project, and what decided it: a hold's reason, or
 * the grant that allows it (`granted`, `track`, or `environment` for a root the front end trusts). `covers` says what a hold
 * is on: `project`, every profile of the project, or `profile`, the one its own config names and no other; `null` when
 * nothing holds it. A checkout that is not trusted is held whatever this says: see the bundle's `trust`.
 *
 * @public
 */
export const SecurityProfileCode = Schema.Struct({
	may_run: Schema.Boolean,
	decided_by: Schema.Literals([...HeldReason.literals, "granted", "track", "environment"]),
	covers: Schema.NullOr(Schema.Literals(["project", "profile"])),
});
/** @public */
export type SecurityProfileCode = typeof SecurityProfileCode.Type;

/**
 * Whether a run would check one bundle for secrets, as that run reports it. `not-checked`: it would not, or not by all the
 * rules that apply, and `reason` says why in okfit's own words. `off`: the check is off in every file, by the bundle's own
 * config, by the project's for an untrusted checkout, and by both for a trusted one. `not-present`: there is no bundle to check.
 *
 * @public
 */
export const SecurityBundleSecrets = Schema.Struct({
	state: Schema.Literals(["checked", "not-checked", "off", "not-present"]),
	reason: Schema.NullOr(Schema.String),
});
/** @public */
export type SecurityBundleSecrets = typeof SecurityBundleSecrets.Type;

/**
 * One bundle of the set.
 *
 * - `trust`: `own`, the project's own repository holds it; `trusted` or `untrusted`, another one does, and the project's config
 *   trusts every checkout it sits in, or does not.
 * - `secrets`: see {@link SecurityBundleSecrets}.
 * - `own_secrets_config`: whether a Betterleaks config of the bundle's own runs beside the project's. `project`: its root is
 *   the project's, so the project's config is its own. `runs`. `none`: it has none. `refused`: it has one that cannot be
 *   used. `not-run`: it has one, and the check is off there or no scanner can be made. `not-opened`: it was not looked for,
 *   because the bundle is not trusted or not present.
 * - `unfiltered_text`: the text of it that okfit's MCP tools and session-start hook hand to an agent as written, with
 *   nothing but the secrets that were found masked: `concepts` (a concept's whole file), `index` (the root `index.md`),
 *   `vocabulary` (the words of its config) and `messages` (what a finding quotes). Empty for a bundle that is not present.
 *
 * @public
 */
export const SecurityBundle = Schema.Struct({
	name: Schema.String,
	state: Schema.Literals(["present", "not-mounted", "invalid"] satisfies ReadonlyArray<BundleState>),
	access: Schema.Literals(["read", "read-write"] satisfies ReadonlyArray<Access>),
	trust: Schema.Literals(["own", "trusted", "untrusted"]),
	secrets: SecurityBundleSecrets,
	own_secrets_config: Schema.Literals(["project", "runs", "none", "refused", "not-run", "not-opened"]),
	unfiltered_text: Schema.Array(Schema.Literals(["concepts", "index", "vocabulary", "messages"])),
});
/** @public */
export type SecurityBundle = typeof SecurityBundle.Type;

/**
 * What okfit checks in a project and what it does not, as `okfit context` and `list_bundles` both report it. It holds no
 * secret, nothing a config or a profile says, and no name but the bundles'. Every key is always present.
 *
 * @public
 */
export const SecurityStatus = Schema.Struct({
	schema: Schema.Literal(1),
	secrets: SecuritySecrets,
	profile_code: SecurityProfileCode,
	/**
	 * Whether `OKFIT_HOOKS` turns every hook of the agent plugin off, in the environment of the process that answers. A
	 * hook's own switch (`OKFIT_SESSION_HOOK`, `OKFIT_VALIDATE_HOOK`) is not read, so `false` does not say that a hook runs.
	 */
	hooks: Schema.Struct({ turned_off_by_okfit_hooks: Schema.Boolean }),
	/** The git-ignored local config file: whether there is one, and whether git tracks it (`null` with no file, and when git could not say). */
	local_config: Schema.Struct({ exists: Schema.Boolean, tracked: Schema.NullOr(Schema.Boolean) }),
	/** Every declared bundle, in declaration order. */
	bundles: Schema.Array(SecurityBundle),
});
/** @public */
export type SecurityStatus = typeof SecurityStatus.Type;

/**
 * Whether `OKFIT_HOOKS` leaves the agent plugin's hooks on: `OKFIT_HOOKS=off` turns every one of them off. The engine reads no environment,
 * so a front end provides it from its own ({@link pluginHooksOf}); with none provided they are on, as they are by default.
 *
 * @public
 */
export const PluginHooks = Context.Reference<boolean>("okfit/PluginHooks", { defaultValue: () => true });

/** What `OKFIT_HOOKS` says, read as the hooks themselves read it: only the word `off` turns them off. @public */
export const pluginHooksOf = (value: string | undefined): boolean => value !== "off";

/** @public */
export interface SecurityStatusInput {
	readonly set: BundleSet;
	readonly resolved: Pick<ResolvedProjectConfig, "codeHold" | "grant" | "trustedCheckouts">;
	/** What makes the scanners, from `openSecrets`. */
	readonly secrets: AskSecrets;
}

/**
 * Whose the bundle is. One that is not present was placed nowhere, so what the config says of its checkout is all there is;
 * and a mounted bundle whose standing is not known is no trusted one.
 */
const trustOf = (entry: BundleEntry, own: boolean, trusted: ReadonlyArray<string>): SecurityBundle["trust"] =>
	entry.state !== "present" && Option.isSome(entry.checkout)
		? trusted.includes(entry.checkout.value)
			? "trusted"
			: "untrusted"
		: (entry.secretsPolicy?.standing ?? (own ? "own" : "untrusted"));

const profileCodeOf = ({
	codeHold,
	grant,
}: Pick<SecurityStatusInput["resolved"], "codeHold" | "grant">): SecurityProfileCode => {
	if (codeHold !== undefined) return { may_run: false, decided_by: codeHold.reason, covers: codeHold.covers };
	const { state } = grant;
	// Nothing holds the code only under a grant that covers it, so the last branch is no state the resolver answers.
	return state === "granted" || state === "track" || state === "environment"
		? { may_run: true, decided_by: state, covers: null }
		: { may_run: false, decided_by: "ungranted", covers: "project" };
};

/** The local file that was loaded, else the one beside the project's file that `--no-local` left out. */
const localConfigOf = (input: SecurityStatusInput) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const { sources } = input.set;
		const project = sources.find(({ tier }) => tier === "project")?.path;
		const file =
			sources.find(({ tier }) => tier === "local")?.path ??
			(project === undefined ? undefined : localConfigPath(project));
		if (file === undefined || !(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))))
			return { exists: false, tracked: null };
		const tracking = yield* trackingOf(file);
		return { exists: true, tracked: tracking === "unknown" ? null : tracking === "tracked" };
	});

/** The sum of the present bundles' answers. */
const stateOf = (answers: ReadonlyArray<SecurityBundleSecrets>): SecuritySecrets["state"] => {
	const some = (state: SecurityBundleSecrets["state"]) => answers.some((answer) => answer.state === state);
	if (answers.length === 0) return "none";
	if (some("checked")) return some("not-checked") || some("off") ? "partial" : "running";
	return some("not-checked") ? "unavailable" : "off";
};

const UNFILTERED: SecurityBundle["unfiltered_text"] = ["concepts", "index", "vocabulary", "messages"];

const configPathOf = (config: SecretsConfig): string | undefined =>
	config._tag === "BuiltIn" ? undefined : config.path;

/**
 * What okfit checks in the project of `set` and what it does not: see {@link SecurityStatus}. It reads the Betterleaks
 * configs that apply and makes their scanners. No bundle is loaded, no file of one is read or scanned, and nothing of an
 * untrusted bundle is opened.
 *
 * @public
 */
export const securityStatus = (
	input: SecurityStatusInput,
): Effect.Effect<SecurityStatus, never, FileSystem.FileSystem | Path.Path | Git | Scope.Scope> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const disk = yield* FileSystem.FileSystem;
		const { set } = input;
		const secretsOf = (entry: BundleEntry): Effect.Effect<SecurityBundleSecrets> =>
			entry.state !== "present"
				? Effect.succeed({ state: "not-present", reason: null })
				: Effect.map(
						input.secrets(entry),
						Option.match({
							onNone: () => ({ state: "off" as const, reason: null }),
							onSome: (status) =>
								status._tag === "Checked"
									? { state: "checked" as const, reason: null }
									: { state: "not-checked" as const, reason: secretsReason(status) },
						}),
					);

		const ownConfigOf = (entry: BundleEntry, own: boolean) =>
			Effect.gen(function* () {
				if (entry.state !== "present") return own ? ("project" as const) : ("not-opened" as const);
				if (entry.projectRoot === set.projectRoot) return "project" as const;
				const rules = rulesOf(entry).find(({ projectRoot }) => projectRoot === entry.projectRoot);
				if (rules === undefined) return "not-opened" as const;
				const config = yield* findSecretsConfig(entry.projectRoot, disk);
				if (config._tag === "BuiltIn") return "none" as const;
				if (config._tag === "Refused") return "refused" as const;
				if (secretsOff(entry, path)) return "not-run" as const;
				// Its config alone, so that a project whose own config is refused does not answer for it.
				const alone = yield* input.secrets({ projectRoot: entry.projectRoot, config: { extensions: {} } });
				if (Option.exists(alone, ({ _tag }) => _tag === "Checked")) return "runs" as const;
				return Option.exists(alone, (answer) => answer._tag !== "Checked" && answer.problem === "config")
					? ("refused" as const)
					: ("not-run" as const);
			});

		const bundles = yield* Effect.forEach(set.bundles, (entry) =>
			Effect.gen(function* () {
				const own = Option.exists(set.own, ({ root }) => root === entry.root);
				return {
					name: UntrustedText.verbatim(entry.name),
					state: entry.state,
					access: entry.access,
					trust: trustOf(entry, own, input.resolved.trustedCheckouts),
					secrets: yield* secretsOf(entry),
					own_secrets_config: yield* ownConfigOf(entry, own),
					unfiltered_text: entry.state === "present" ? UNFILTERED : [],
				};
			}),
		);
		const answers = bundles.flatMap(({ secrets }) => (secrets.state === "not-present" ? [] : [secrets]));
		const asked = answers.some(({ state }) => state !== "off");
		const used = asked ? configPathOf(yield* findSecretsConfig(set.projectRoot, disk)) : undefined;
		const state = stateOf(answers);
		const secrets: SecuritySecrets = {
			state,
			reason: state === "unavailable" ? (answers.find(({ reason }) => reason !== null)?.reason ?? null) : null,
			config: used === undefined ? null : path.relative(set.projectRoot, used).split(path.sep).join("/"),
		};

		return {
			schema: 1 as const,
			secrets,
			profile_code: profileCodeOf(input.resolved),
			hooks: { turned_off_by_okfit_hooks: !(yield* PluginHooks) },
			local_config: yield* localConfigOf(input),
			bundles,
		};
	});
