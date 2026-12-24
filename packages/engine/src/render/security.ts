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

/**
 * Whether files are checked for secrets here, by the project's rules. `running`: a scanner was made. `unavailable`: none
 * could be, and `reason` says why in okfit's own words. `off`: the project's config turns the check off everywhere.
 * `config` is the project's Betterleaks config, relative to its root: the one in use, or with `unavailable` the one that
 * would be or that was refused. `null` is the built-in rules, or a check that is off.
 *
 * @public
 */
export const SecuritySecrets = Schema.Struct({
	state: Schema.Literals(["running", "unavailable", "off"]),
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
 * One bundle of the set.
 *
 * - `trust`: `own`, the project's own repository holds it; `trusted` or `untrusted`, another one does, and the project's config
 *   trusts every checkout it sits in, or does not.
 * - `own_secrets_config`: whether a Betterleaks config of the bundle's own runs beside the project's. `project`: the
 *   project's rules are the only ones, since the bundle is the project's. `runs`. `none`: it has none. `refused`: it has one
 *   that cannot be used. `not-run`: it has one, and nothing is scanned (see `secrets`). `not-opened`: it was not looked for,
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
	/** Whether the agent plugin's hooks are on, as the environment of the process that answers says. */
	hooks: Schema.Struct({ enabled: Schema.Boolean }),
	/** The git-ignored local config file: whether there is one, and whether git tracks it (`null` with no file, and when git could not say). */
	local_config: Schema.Struct({ exists: Schema.Boolean, tracked: Schema.NullOr(Schema.Boolean) }),
	/** Every declared bundle, in declaration order. */
	bundles: Schema.Array(SecurityBundle),
});
/** @public */
export type SecurityStatus = typeof SecurityStatus.Type;

/**
 * Whether the agent plugin's hooks are on: `OKFIT_HOOKS=off` turns every one of them off. The engine reads no environment,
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
		const status = yield* input.secrets({ projectRoot: set.projectRoot, config: set.config });
		const used = Option.isNone(status) ? undefined : configPathOf(yield* findSecretsConfig(set.projectRoot, disk));
		const secrets: SecuritySecrets = {
			...Option.match(status, {
				onNone: () => ({ state: "off" as const, reason: null }),
				onSome: (answer) =>
					answer._tag === "Checked"
						? { state: "running" as const, reason: null }
						: { state: "unavailable" as const, reason: secretsReason(answer) },
			}),
			config: used === undefined ? null : path.relative(set.projectRoot, used).split(path.sep).join("/"),
		};

		const ownConfigOf = (entry: BundleEntry, own: boolean, trust: SecurityBundle["trust"]) =>
			Effect.gen(function* () {
				if (own || trust === "own") return "project" as const;
				if (trust === "untrusted" || entry.state !== "present") return "not-opened" as const;
				if (entry.projectRoot === set.projectRoot) return "project" as const;
				const config = yield* findSecretsConfig(entry.projectRoot, disk);
				if (config._tag === "BuiltIn") return "none" as const;
				if (config._tag === "Refused") return "refused" as const;
				if (secretsOff(entry)) return "not-run" as const;
				const alone = yield* input.secrets({ projectRoot: entry.projectRoot, config: { extensions: {} } });
				if (Option.exists(alone, ({ _tag }) => _tag === "Checked")) return "runs" as const;
				return Option.exists(alone, (answer) => answer._tag !== "Checked" && answer.problem === "config")
					? ("refused" as const)
					: ("not-run" as const);
			});

		return {
			schema: 1 as const,
			secrets,
			profile_code: profileCodeOf(input.resolved),
			hooks: { enabled: yield* PluginHooks },
			local_config: yield* localConfigOf(input),
			bundles: yield* Effect.forEach(set.bundles, (entry) =>
				Effect.gen(function* () {
					const own = Option.exists(set.own, ({ root }) => root === entry.root);
					const trust = trustOf(entry, own, input.resolved.trustedCheckouts);
					return {
						name: UntrustedText.verbatim(entry.name),
						state: entry.state,
						access: entry.access,
						trust,
						own_secrets_config: yield* ownConfigOf(entry, own, trust),
						unfiltered_text:
							entry.state !== "present"
								? []
								: own
									? (["concepts", "index", "vocabulary", "messages"] as const)
									: (["concepts"] as const),
					};
				}),
			),
		};
	});
