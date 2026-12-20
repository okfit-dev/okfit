import type { ConfigReadError } from "@effected/config-file";
import { UntrustedText } from "@effected/kit";
import { OkfitConfig, OkfitConfigFile } from "@okfit/core";
import type { PlatformError } from "effect";
import { Console, Effect, FileSystem, Option, Path, Struct } from "effect";
import type { Digest } from "effect/crypto";
import type { ConfigMalformedError } from "../errors.js";
import type { ProfileRefusal, ProfileScope } from "../profiles/external.js";
import type { LoadedProfile } from "../profiles/load.js";
import { ProfileResolver } from "../profiles/resolver.js";
import { untrustedLine } from "../render/plainLine.js";
import type { DiscoveredConfig } from "./anchor.js";
import { resolveBundleRoot, resolveProjectRoot } from "./anchor.js";
import type { ConfigSourceInfo } from "./local.js";
import { localConfigPath, tierOfResolver } from "./local.js";
import { readLocalOverlay } from "./overlay.js";
import type { ProfileProse } from "./prose.js";
import { NO_PROFILE_PROSE, profileProseOf } from "./prose.js";
import type { BundleSetConfigError } from "./set.js";

/**
 * The profile name core's `OkfitConfig.DEFAULTS.bundle.profile` sets at runtime
 * (the frozen literal always sets it), but `bundle` and `profile` are both
 * `optionalKey` in the schema, so the type checker sees `string | undefined`
 * two levels deep. The `?? "none"` fallback here is unreachable
 * in practice; it exists only to satisfy `noUncheckedIndexedAccess`-style
 * strictness without a non-null assertion. The engine names no profile of its
 * own: the built-in ones are handed to its resolver by the front end. Formerly duplicated identically
 * in `commands/validate.ts` and `commands/context.ts`; this is its one home
 * now that both commands delegate to {@link resolveProjectConfig}.
 *
 * @public
 */
export const DEFAULT_PROFILE_NAME: string = (() => {
	const profile = OkfitConfig.DEFAULTS.bundle?.profile;
	return typeof profile === "string" ? profile : "none";
})();

/**
 * Everything `validate` and `context`'s handlers derive from config
 * discovery before diverging (contract §8.3): the merged config, the
 * resolved profile (and its name after the "none"/default rule), the
 * discovery source (if any), and the project/bundle roots.
 *
 * @public
 */
export interface ResolvedProjectConfig {
	readonly projectRoot: string;
	readonly bundleRoot: string;
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	readonly profileName: string;
	/** The strings of `config` the profile wrote and the project's files did not override: another author's text. */
	readonly profileProse: ProfileProse;
	/** Why a profile the config names by `path` or `package` did not load: at most one; the bundle then validates against the defaults. */
	readonly profileFindings: ReadonlyArray<ProfileRefusal>;
	readonly discovered: Option.Option<DiscoveredConfig>;
	/**
	 * `discovered`'s path, or `undefined` when no config file was found; what `RunOptions.configPath` and
	 * `BundleInputs.configPath` take.
	 */
	readonly configPath: string | undefined;
	/** Every config file that was loaded, in load order (later overrides earlier). */
	readonly sources: ReadonlyArray<ConfigSourceInfo>;
	/** The winning file alone, before the profile and the local overlay (`{ extensions: {} }` when none). */
	readonly fileConfig: OkfitConfig;
	/** The local overlay file's own content, when it exists and was not skipped. */
	readonly localConfig: Option.Option<OkfitConfig>;
	/**
	 * Whether the config that won is a project's own (the project file, its local overlay, an explicit `--config`, or no
	 * file at all) rather than a user-level or system one. Only a project's config switches profile code and trusts a checkout.
	 */
	readonly projectTier: boolean;
	/**
	 * What the project's config lets a profile's code do: `disallowed` when `[profiles] allow_code = false` is in the
	 * project's file or its local overlay (false wins from either) or the winning config is not a project's, else `run`.
	 */
	readonly profileCode: "run" | "disallowed";
}

/**
 * Input to {@link resolveProjectConfig}: the same three values every command
 * handler already has in hand (its own `--root` flag, its own
 * `--config` flag, and `process.cwd()`) — nothing this function needs is
 * read from `process` itself.
 *
 * @public
 */
export interface ResolveProjectConfigInput {
	readonly pathArg: Option.Option<string>;
	readonly explicitConfigPath: Option.Option<string>;
	readonly cwd: string;
	/** Skip the local overlay file. */
	readonly noLocal?: boolean;
}

/**
 * `DEFAULTS < the file's profile < the file`: resolves the profile the file names through the {@link ProfileResolver} (`bundle.profile`, else the
 * default; `"none"` skips it), warns about an unknown name and continues with defaults (K-4), and merges. The one
 * step `resolveProjectConfig` and a mounted bundle's governing config share.
 *
 * @internal
 */
export const mergeWithProfile = (
	file: OkfitConfig,
	scope?: ProfileScope | typeof NOT_A_PROJECT_CONFIG,
): Effect.Effect<
	{
		readonly config: OkfitConfig;
		readonly profile: Option.Option<LoadedProfile>;
		readonly profileName: string;
		/** The strings of `config` the profile wrote and `file` did not override. */
		readonly profileProse: ProfileProse;
		/** What went wrong loading a profile the file names by `path` or `package`: at most one, as the finding to report. */
		readonly profileFindings: ReadonlyArray<ProfileRefusal>;
	},
	never,
	ProfileResolver | FileSystem.FileSystem | Path.Path | Digest.Digest
> =>
	Effect.gen(function* () {
		const resolver = yield* ProfileResolver;
		const requested = file.bundle?.profile ?? DEFAULT_PROFILE_NAME;
		let profile: Option.Option<LoadedProfile>;
		let profileName: string;
		let profileFindings: ReadonlyArray<ProfileRefusal> = [];
		if (typeof requested === "string") {
			profileName = requested;
			profile = requested === "none" ? Option.none() : yield* resolver.resolve(requested);
			if (requested !== "none" && Option.isNone(profile)) {
				yield* Console.error(
					`warning: unknown profile "${UntrustedText.verbatim(requested)}"; continuing with defaults`,
				);
			}
		} else {
			profileName = profileLabel(requested);
			const outcome = yield* externalProfile(resolver, requested, scope);
			profile = outcome._tag === "Loaded" ? Option.some(outcome.profile) : Option.none();
			profileFindings = outcome._tag === "Loaded" ? [] : [outcome.refusal];
		}
		const base = Option.match(profile, {
			onNone: () => OkfitConfig.DEFAULTS,
			onSome: (p) => OkfitConfig.merge(OkfitConfig.DEFAULTS, p.config),
		});
		const profileProse = Option.match(profile, {
			onNone: () => NO_PROFILE_PROSE,
			onSome: (p) => profileProseOf(p.config, file),
		});
		return { config: OkfitConfig.merge(base, file), profile, profileName, profileProse, profileFindings };
	});

/**
 * The scope of a config that is not a project's (the user and system tiers, whose project root is only the directory the
 * user stands in): a profile by `path` or `package` named there is refused before any file is looked at, because the code
 * it would run is the repository's, not the user's.
 *
 * @internal
 */
export const NOT_A_PROJECT_CONFIG = "not-a-project-config" as const;

/** The table form of `[bundle] profile`, as the config decodes it. */
type ProfileTable = Exclude<NonNullable<NonNullable<OkfitConfig["bundle"]>["profile"]>, string>;

/**
 * What `[bundle] profile` is called where a name is shown (`profile_requested`, the language server's bundle summary): a
 * name as written, or `path:<path>` / `package:<name>` for a table. The text is the config's own and an untrusted
 * string: whatever shows it cleans it.
 *
 * @public
 */
export const profileLabel = (
	profile: string | { readonly path?: string | undefined; readonly package?: string | undefined },
): string =>
	typeof profile === "string"
		? profile
		: profile.path !== undefined && profile.package === undefined
			? `path:${profile.path}`
			: profile.package !== undefined && profile.path === undefined
				? `package:${profile.package}`
				: "(unresolved profile table)";

/** The profile a table names, or the refusal: both or neither of `path` and `package`, and no scope to resolve from, are refusals. */
const externalProfile = (
	resolver: ProfileResolver["Service"],
	table: ProfileTable,
	scope: ProfileScope | typeof NOT_A_PROJECT_CONFIG | undefined,
) => {
	const refused = (message: string) =>
		Effect.succeed({
			_tag: "Refused",
			refusal: { code: "profile-unloadable", message: `[bundle.profile] ${message}` },
		} as const);
	if ((table.path === undefined) === (table.package === undefined)) {
		return refused('the table must set exactly one of "path" and "package"');
	}
	if (scope === NOT_A_PROJECT_CONFIG) {
		const named = table.path === undefined ? `package "${table.package ?? ""}"` : `path "${table.path}"`;
		return refused(
			`${untrustedLine(named)}: a profile by path or package can only be named by a project's config, not by one outside the project`,
		);
	}
	if (scope === undefined) return refused("there is no project root to resolve the profile from");
	return resolver.resolveExternal(table, scope);
};

/**
 * The winning discovered config file, decoded.
 *
 * @internal
 */
export interface ProjectConfigFile {
	/** The path as discovery reported it (`--config` may be relative). */
	readonly path: string;
	readonly resolver: string;
	readonly dir?: string;
	readonly value: OkfitConfig;
}

/**
 * Discovers the config file and decodes the winner; `None` when discovery found no config file.
 *
 * @internal
 */
export const readProjectConfigFile: Effect.Effect<
	Option.Option<ProjectConfigFile>,
	ConfigReadError,
	OkfitConfigFile
> = Effect.gen(function* () {
	const okfitConfigFile = yield* OkfitConfigFile;
	const sources = yield* okfitConfigFile.discover;
	const source = sources[0];
	return source === undefined
		? Option.none()
		: Option.some({
				path: source.path,
				resolver: source.resolver,
				...(source.match?.dir !== undefined ? { dir: source.match.dir } : {}),
				value: source.value,
			});
});

/**
 * The local override beside `projectFilePath`, decoded merged with the project file: `None` when the file is not
 * there. Only "the file is not there" is silent: `exists` maps NotFound to false and re-fails every other reason (a
 * PlatformError), and a read failure (a directory, no permission) stays a read error naming the path, never
 * "malformed".
 *
 * @internal
 */
export const readLocalConfigFile = (
	projectFilePath: string,
): Effect.Effect<
	Option.Option<{ readonly path: string; readonly value: OkfitConfig }>,
	ConfigMalformedError | ConfigReadError | PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const candidate = localConfigPath(projectFilePath);
		if (!(yield* fs.exists(candidate))) return Option.none();
		return Option.some({ path: candidate, value: yield* readLocalOverlay(projectFilePath, candidate) });
	});

/**
 * Which file, if any, takes a local override: the absolute path of a project-tier or `--config` winner. The path comes
 * from the discovered source (absolute) rather than the raw `--config` value, which may be relative (the explicit
 * resolver reports it as given), so it is made absolute against the caller's cwd.
 *
 * @internal
 */
export const projectFilePathOf = (
	input: ResolveProjectConfigInput,
	file: Option.Option<ProjectConfigFile>,
	path: Path.Path,
): string | undefined =>
	Option.isSome(file) && (Option.isSome(input.explicitConfigPath) || file.value.resolver === "project")
		? path.resolve(input.cwd, file.value.path)
		: undefined;

/**
 * Everything {@link resolveProjectConfig} does after its two reads: merge the local override, resolve the profile and
 * the K-4 unknown-profile warning, merge `DEFAULTS < profile < file` (D-28), then resolve the project and bundle roots
 * (K-12). Reads no file.
 *
 * @internal
 */
export const resolveProjectConfigFrom = (
	input: ResolveProjectConfigInput,
	file: Option.Option<ProjectConfigFile>,
	local: Option.Option<{ readonly path: string; readonly value: OkfitConfig }>,
): Effect.Effect<ResolvedProjectConfig, never, Path.Path | FileSystem.FileSystem | Digest.Digest | ProfileResolver> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const discoveredSource = Option.getOrUndefined(file);
		const fileConfig: OkfitConfig = discoveredSource === undefined ? { extensions: {} } : discoveredSource.value;
		const discoveredPath = discoveredSource === undefined ? undefined : path.resolve(input.cwd, discoveredSource.path);
		const localConfig: Option.Option<OkfitConfig> = Option.map(local, (found) => found.value);
		const loaded: ReadonlyArray<ConfigSourceInfo> = [
			...(discoveredSource === undefined
				? []
				: [
						{
							path: discoveredPath ?? discoveredSource.path,
							tier: Option.isSome(input.explicitConfigPath) ? "project" : tierOfResolver(discoveredSource.resolver),
						} as const,
					]),
			...Option.match(local, {
				onNone: () => [],
				onSome: (found) => [{ path: found.path, tier: "local" } as const],
			}),
		];
		// Only a project's config (the project file, its local overlay, or an explicit `--config`) may name a profile by path or
		// package, and only it holds the profile code switch: a user-tier or system config has no repository, its "project
		// root" being wherever the user stands, so what it says about code could only ever be applied to a repository it did
		// not choose.
		const projectTier = Option.isSome(input.explicitConfigPath) || discoveredSource?.resolver === "project";
		const overlaid: OkfitConfig = Option.match(localConfig, {
			onNone: () => fileConfig,
			onSome: (overlay) => OkfitConfig.merge(fileConfig, overlay),
		});
		// `allow_code = false` wins: the ordinary merge lets the local file's `true` override a tracked `false`, so the stricter
		// setting is taken from the two files themselves. A config outside the project neither enables nor disables.
		const ownsProject = projectTier || discoveredSource === undefined;
		const codeSwitchedOff =
			ownsProject &&
			(fileConfig.profiles?.allow_code === false ||
				Option.exists(localConfig, (overlay) => overlay.profiles?.allow_code === false));
		const effectiveFile: OkfitConfig = !ownsProject
			? Struct.omit(overlaid, ["profiles"])
			: codeSwitchedOff
				? { ...overlaid, profiles: { ...overlaid.profiles, allow_code: false } }
				: overlaid;

		const discovered: Option.Option<DiscoveredConfig> =
			discoveredSource === undefined
				? Option.none()
				: Option.some({
						path: discoveredSource.path,
						resolver: discoveredSource.resolver,
						...(discoveredSource.dir !== undefined ? { dir: discoveredSource.dir } : {}),
					});
		const projectRoot = resolveProjectRoot({
			pathArg: input.pathArg,
			explicitConfigPath: input.explicitConfigPath,
			discovered,
			cwd: input.cwd,
			path,
		});
		const {
			config: merged,
			profile,
			profileName,
			profileProse,
			profileFindings,
		} = yield* mergeWithProfile(
			effectiveFile,
			ownsProject
				? { projectRoot, confineRoot: projectRoot, code: codeSwitchedOff ? "disallowed" : "run" }
				: NOT_A_PROJECT_CONFIG,
		);
		const bundleRoot = resolveBundleRoot(projectRoot, merged, path);

		return {
			projectRoot,
			bundleRoot,
			config: merged,
			profile,
			profileName,
			profileProse,
			profileFindings,
			discovered,
			configPath: discoveredSource?.path,
			sources: loaded,
			fileConfig,
			localConfig,
			projectTier: ownsProject,
			profileCode: ownsProject && !codeSwitchedOff ? "run" : "disallowed",
		};
	});

/**
 * The config-resolution step byte-identical between `validate` and
 * `context`'s handlers (A2 review finding): discover, pick `sources[0]`,
 * default `{ extensions: {} }`, resolve the profile name and the K-4
 * unknown-profile warning, merge `DEFAULTS < profile < file` (D-28), then
 * resolve the project and bundle roots (K-12). Every message string and the
 * merge order are unchanged from the two commands' former inline copies.
 *
 * It reads the project config file, then the local one when the project config is a file and `noLocal` is not set, then
 * resolves the config from what it read, which touches no file.
 *
 * @public
 */
export const resolveProjectConfig = (
	input: ResolveProjectConfigInput,
): Effect.Effect<
	ResolvedProjectConfig,
	ConfigReadError | ConfigMalformedError | BundleSetConfigError | PlatformError.PlatformError,
	OkfitConfigFile | Path.Path | FileSystem.FileSystem | Digest.Digest | ProfileResolver
> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const file = yield* readProjectConfigFile;
		// The overlay applies only when the winning source is a project file (discovered by the "project" resolver, or
		// named with --config), and sits beside that file.
		const projectFilePath = projectFilePathOf(input, file, path);
		const local =
			projectFilePath !== undefined && input.noLocal !== true
				? yield* readLocalConfigFile(projectFilePath)
				: Option.none();
		return yield* resolveProjectConfigFrom(input, file, local);
	}).pipe(Effect.withSpan("ProjectConfig.resolve"));
