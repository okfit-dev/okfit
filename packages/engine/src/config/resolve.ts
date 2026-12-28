import type { ConfigReadError } from "@effected/config-file";
import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { PluginDeclaration } from "@okfit/core";
import { OkfitConfig, OkfitConfigFile } from "@okfit/core";
import type { PlatformError } from "effect";
import { Console, Effect, FileSystem, Option, Path, Struct } from "effect";
import type { Digest } from "effect/crypto";
import type { ConfigMalformedError } from "../errors.js";
import type { CodeHold, HeldReason, ProfileHeld } from "../grants/held.js";
import {
	FOREIGN_OWNER_HINT,
	grantHoldOf,
	heldFor,
	scopeCodeOf,
	unreadableHold,
	withForeignOwnerHint,
} from "../grants/held.js";
import type { GrantLookup } from "../grants/reference.js";
import { grantsNothing } from "../grants/reference.js";
import type { ComposeProblem, Composition } from "../plugins/compose.js";
import { compose, pluginNotesOf, qualifiedProfile } from "../plugins/compose.js";
import type { PluginRun } from "../plugins/gate.js";
import { pluginRun, refusingKey } from "../plugins/gate.js";
import type { PluginOutcome, PluginScope } from "../plugins/resolver.js";
import { PluginResolver } from "../plugins/resolver.js";
import type { ExternalOutcome, ProfileRefusal, ProfileScope, ProfileSourceNote } from "../profiles/external.js";
import type { LoadedProfile } from "../profiles/load.js";
import { ProfileResolver } from "../profiles/resolver.js";
import { untrustedLine } from "../render/plainLine.js";
import { withinRoot } from "../validate/repository.js";
import type { DiscoveredConfig } from "./anchor.js";
import { resolveBundleRoot, resolveProjectRoot } from "./anchor.js";
import { diskIdentity } from "./identity.js";
import { machineConfigLayer } from "./layer.js";
import type { ConfigSourceInfo } from "./local.js";
import { localConfigPath, tierOfResolver } from "./local.js";
import type { Tracking } from "./localTracked.js";
import { trackingOf } from "./localTracked.js";
import { readLocalOverlay } from "./overlay.js";
import { HostRestriction } from "./owner.js";
import type { ProfileProse } from "./prose.js";
import { NO_PROFILE_PROSE, profileProseOf } from "./prose.js";
import type { ConfigServices } from "./services.js";
import type { BundleSetConfigError } from "./set.js";
import { mergeResolvedConfig } from "./severityLayers.js";
import type { WorkingRepositoryJudgement } from "./workingRepository.js";
import { judgeWorkingRepository, judgedConfigFiles } from "./workingRepository.js";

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
	/** Where the code the config names resolves from and may not leave: the directory of the project that holds the config, whatever `--root` says. */
	readonly configRoot: string;
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	readonly profileName: string;
	/** The strings of `config` the profile wrote and the project's files did not override: another author's text. */
	readonly profileProse: ProfileProse;
	/** Why a profile the config names by `path` or `package` did not load: at most one; the bundle then validates against the defaults. */
	readonly profileFindings: ReadonlyArray<ProfileRefusal>;
	/** The files the profile was read from (none for a built-in or one that was refused before its files were read) and the module of each plugin: what a front end watches. */
	readonly profileSources: ReadonlyArray<ProfileSourceNote>;
	/** What the profile and the declared plugins give together, with every declared plugin and what became of it. */
	readonly composition: Composition;
	/** What is wrong with what the config says of its plugins, one that did not load included. @internal */
	readonly pluginProblems: ReadonlyArray<ComposeProblem>;
	/** Why no plugin runs for this project, whichever config declares it ({@link PluginGate.off}); `undefined` when they may. */
	readonly pluginsOff: string | undefined;
	/** The user-level and system configs, the one that governs included, with a `[plugins]` table: it loads nothing there. */
	readonly pluginsIgnoredIn: ReadonlyArray<string>;
	readonly discovered: Option.Option<DiscoveredConfig>;
	/**
	 * `discovered`'s path, or `undefined` when no config file was found; what `RunOptions.configPath`
	 * takes.
	 */
	readonly configPath: string | undefined;
	/** Every config file that was loaded, in load order (later overrides earlier). */
	readonly sources: ReadonlyArray<ConfigSourceInfo>;
	/** The winning file alone, before the profile and the local overlay (`{ extensions: {} }` when none). */
	readonly fileConfig: OkfitConfig;
	/** The local overlay file's own content, when it exists and was not skipped. */
	readonly localConfig: Option.Option<OkfitConfig>;
	/**
	 * Why this config's profile code is held, and how that is lifted: the first hold that decided, or `undefined` when nothing holds
	 * it. In the order they are judged:
	 *
	 * - the switch (`covers` is `project`, the code is `disallowed`): the config is not a project's own (`not-project`: a user-level
	 *   or system one won; the project file, its local overlay, an explicit `--config` and no file at all are the project's), the
	 *   host holds it (`host`), a config says `allow_code = false` (`config-false`), or none says `true` (`config-unset`);
	 * - where the config sits and who owns it (`project`, `untrusted`): `outside-repository`, `repository-marker` or `owner`, with
	 *   `grants-unreadable` in place of an `owner` hold a grant that cannot be believed would have lifted;
	 * - the grants (`project`, `untrusted`): `grants-unreadable` or `ungranted`;
	 * - the files of the profile it names (`profile`, `untrusted`): `owner`, `grant-stale` or `changed-while-loading`. This one says nothing about another
	 *   bundle's profile.
	 *
	 * It is judged whether or not the config names a profile with code: a bundle's own `held` says what was in fact held.
	 */
	readonly codeHold: CodeHold | undefined;
	/**
	 * What the user's profile-code grants say about the working repository's root (the repository root, else the real working
	 * directory): the one grant every bundle of the project is judged against, a trusted checkout's included.
	 */
	readonly grant: GrantLookup;
	/** Whether the loaded profile's digest is the one the grant recorded; `null` when none was compared (no grant, or no code module). */
	readonly profileDigestMatches?: boolean | null;
	/**
	 * The user-level and system configs below the one that governs that set `[profiles] allow_code = true`, nearest first. It grants
	 * nothing there: the paths are kept only to say so (`config-misplaced-key`), and no decision about code reads them.
	 */
	readonly allowCodeIgnoredIn: ReadonlyArray<string>;
	/** The user id profile code may come from (see `judgeWorkingRepository` in workingRepository.ts); `undefined` when none could be established. */
	readonly codeOwner: number | undefined;
	/**
	 * Set when the owner of the working directory stood in for the user, because the front end asked for that fallback (a
	 * platform with no user id): the words that say the weaker check decided. It is added to the findings that say code was
	 * held for ownership.
	 */
	readonly codeOwnerNote?: string;
	/** The real path of the root of the git repository that holds the working directory, when one does. */
	readonly workingRepository: string | undefined;
	/**
	 * The names of the declared checkouts the project's config trusts: `trusted = true` in the project's file or its local
	 * overlay (the overlay's value wins, so it can withdraw a grant), and a local `trusted = false` withdraws one even under
	 * `--no-local`. Read from those files alone, never from the profile-merged config. Empty when the winning config is not
	 * a project's.
	 */
	readonly trustedCheckouts: ReadonlyArray<string>;
}

/**
 * The local overlay as {@link resolveProjectConfigFrom} takes it. With `refusalsOnly` (`--no-local`) the file's content and
 * its grants are dropped and only what it withholds counts: `[profiles] allow_code = false` and `trusted = false`.
 *
 * @internal
 */
export interface LocalConfigFile {
	readonly path: string;
	readonly value: OkfitConfig;
	readonly refusalsOnly?: boolean;
	/** The file could not be read (`--no-local` only): nothing can be said about what it withholds, so code is withheld. */
	readonly unreadable?: boolean;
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
	/**
	 * The system config root to ask instead of `/etc` when `explicitConfigPath` is given, as `buildConfigLayer`'s option of
	 * the same name is without one: a test passes both the same directory. For tests only. No front end sets it, and none may take
	 * it from a flag, the environment or a config: whoever moves the system tier lifts its `allow_code = false`.
	 */
	readonly systemConfigDir?: string;
}

/**
 * `DEFAULTS < the file's profile < the severity layers < the file` (`mergeConfig`): resolves the profile the file names through the {@link ProfileResolver} (`bundle.profile`, else the
 * default; `"none"` skips it), warns about an unknown name and continues with defaults (K-4), and merges. The one
 * step `resolveProjectConfig` and a mounted bundle's governing config share. `warned` is the unknown names the resolution
 * has warned about: one in it is not told again, and one told now is added. `plugins` is where the plugins `file` declares
 * are resolved from and whether they may run; without it none is. A name of the form `<plugin>/<profile>` is one of theirs.
 *
 * @internal
 */
export const mergeWithProfile = (
	file: OkfitConfig,
	scope?: ProfileScope | typeof NOT_A_PROJECT_CONFIG,
	warned: Set<string> = new Set(),
	plugins?: (name: string, declaration: PluginDeclaration) => PluginScope,
): Effect.Effect<
	{
		readonly config: OkfitConfig;
		readonly profile: Option.Option<LoadedProfile>;
		readonly profileName: string;
		/** The strings of `config` the profile wrote and `file` did not override. */
		readonly profileProse: ProfileProse;
		/** What went wrong loading a profile the file names by `path` or `package`: at most one, as the finding to report. */
		readonly profileFindings: ReadonlyArray<ProfileRefusal>;
		/** The files a profile named by `path` or `package` was read from (none for a built-in), and why its current text is not in force. */
		readonly profileSources: ReadonlyArray<ProfileSourceNote>;
		/** Why the profile's code was held although the scope said `run`: a file it is made of is owned by another user, or the grant does not cover it. */
		readonly profileHeld: ProfileHeld | undefined;
		/** Whether the profile's digest is the one the grant recorded; `undefined` when none was compared. */
		readonly profileDigestMatches: boolean | null | undefined;
		readonly composition: Composition;
		readonly pluginProblems: ReadonlyArray<ComposeProblem>;
	},
	never,
	ProfileResolver | PluginResolver | FileSystem.FileSystem | Path.Path | Digest.Digest
> =>
	Effect.gen(function* () {
		const resolver = yield* ProfileResolver;
		const requested = file.bundle?.profile ?? DEFAULT_PROFILE_NAME;
		let profile: Option.Option<LoadedProfile>;
		let profileName: string;
		let profileFindings: ReadonlyArray<ProfileRefusal> = [];
		let profileSources: ReadonlyArray<ProfileSourceNote> = [];
		let profileHeld: ProfileHeld | undefined;
		let profileDigestMatches: boolean | null | undefined;
		if (typeof requested === "string") {
			profileName = requested;
			const qualified = qualifiedProfile(requested) !== undefined;
			profile = requested === "none" || qualified ? Option.none() : yield* resolver.resolve(requested);
			if (requested !== "none" && !qualified && Option.isNone(profile) && !warned.has(requested)) {
				warned.add(requested);
				yield* Console.error(
					`warning: unknown profile "${UntrustedText.verbatim(requested)}"; continuing with defaults`,
				);
			}
		} else {
			profileName = profileLabel(requested);
			const outcome = yield* externalProfile(resolver, requested, scope);
			profile = outcome._tag === "Loaded" ? Option.some(outcome.profile) : Option.none();
			const refusal = outcome._tag === "Loaded" ? outcome.retained : outcome.refusal;
			profileFindings = refusal === undefined ? [] : [refusal];
			profileSources = outcome.sources === undefined ? [] : [{ ...outcome.sources, refusal: refusal?.message }];
			if (outcome._tag === "Loaded") {
				const { heldBecause: because, heldReason: reason } = outcome;
				profileHeld =
					because === undefined || reason === undefined
						? undefined
						: heldFor(reason, because, { foreignOwner: because.includes(FOREIGN_OWNER_HINT) });
				profileDigestMatches = outcome.digestMatches;
			}
		}
		const declared = plugins === undefined ? {} : (file.plugins ?? {});
		const composed = compose({
			requested: typeof requested === "string" ? requested : undefined,
			profile,
			declared,
			outcomes: yield* pluginOutcomes(declared, plugins),
		});
		const { composition } = composed;
		const { config: layer } = composition;
		return {
			config: yield* mergeResolvedConfig(layer, file),
			profile: composed.profile,
			profileName,
			// Another author's text all of it, a plugin's as much as a profile's.
			profileProse: layer === undefined ? NO_PROFILE_PROSE : profileProseOf(layer, file),
			profileFindings,
			profileSources: [...profileSources, ...pluginNotesOf(composition)],
			profileHeld,
			profileDigestMatches,
			composition,
			pluginProblems: composed.problems,
		};
	});

/** What the resolver answers for each declared plugin. The resolver is asked for only when there is one. */
const pluginOutcomes = (
	declared: NonNullable<OkfitConfig["plugins"]>,
	scopeOf: ((name: string, declaration: PluginDeclaration) => PluginScope) | undefined,
) =>
	Effect.gen(function* () {
		const outcomes = new Map<string, PluginOutcome>();
		if (scopeOf === undefined) return outcomes;
		for (const [name, declaration] of Object.entries(declared)) {
			const resolver = yield* PluginResolver;
			outcomes.set(name, yield* resolver.resolve(name, declaration, scopeOf(name, declaration)));
		}
		return outcomes;
	});

/**
 * Where the plugins of the config at `root` are resolved from, and what they may not leave: the repository that holds it, or
 * the directory itself when none does. Both are real paths, as the boundary checks compare them.
 *
 * @internal
 */
export const pluginScopeAt = (
	root: string,
	repository: string | undefined,
	run: PluginRun,
): Effect.Effect<PluginScope & PluginRun, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const projectRoot = yield* (yield* FileSystem.FileSystem).realPath(root).pipe(Effect.orElseSucceed(() => root));
		const inside = repository !== undefined && withinRoot(repository, projectRoot, path);
		return { projectRoot, confineRoot: inside ? repository : projectRoot, ...run };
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
	const refused = (message: string): Effect.Effect<ExternalOutcome> =>
		Effect.succeed({
			_tag: "Refused",
			refusal: { code: "profile-unloadable", message: `[bundle.profile] ${message}` },
		});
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
	/**
	 * The user-level or system config (a source below the winner) that sets `[profiles] allow_code = false`, if one does:
	 * its path. Only a `false` has effect from there, as a machine-wide refusal that holds profile code in every project.
	 */
	readonly refusedBy?: string;
	/**
	 * The user-level and system configs below the winner that set `[profiles] allow_code = true`, which has no effect from
	 * there: their paths. A file that several tiers reach is listed once, and the winner itself (`--config` may name the user's
	 * own config, whose `true` then takes effect) never.
	 */
	readonly allowCodeIgnoredIn?: ReadonlyArray<string>;
	/** The tier of the user-level or system config below the winner that sets `load_plugins = false`, which holds everywhere. */
	readonly pluginsRefusedBy?: ConfigSourceInfo["tier"];
	/** The user-level and system configs below the winner with a `[plugins]` table, which loads nothing from there: their paths. */
	readonly pluginsIgnoredIn?: ReadonlyArray<string>;
}

/** The machine's own tiers, built once: what {@link readProjectConfigFile} asks when `--config` leaves them out of its own chain. */
const MACHINE_TIERS = machineConfigLayer();

/**
 * The paths of `below` that are neither `governing` nor a file listed before them: a tier may reach a file through a link, be
 * the same directory as another tier, or spell a path in another letter case. Files are the same by device and inode; without
 * an inode by real path, and a path that cannot be resolved stands for itself.
 */
const otherFiles = (governing: string, below: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const seen = new Set([yield* diskIdentity(governing)]);
		const others: Array<string> = [];
		for (const file of below) {
			const identity = yield* diskIdentity(file);
			if (seen.has(identity)) continue;
			seen.add(identity);
			others.push(file);
		}
		return others;
	});

/**
 * Discovers the config file and decodes the winner; `None` when discovery found no config file.
 *
 * @remarks
 * Also finds what the machine's own tiers say of profile code: the refusal (`ProjectConfigFile.refusedBy`) and the grants
 * that count for nothing (`allowCodeIgnoredIn`). Without `--config` they are in the sources discovery returned below the
 * winner. With `--config` the chain is the one explicit path alone, so the user, native and system tiers are asked
 * separately, for that switch and nothing else: what they say is not merged, and a file there that does not parse fails the
 * read as it does without the flag.
 *
 * @internal
 */
export const readProjectConfigFile = (
	options: Pick<ResolveProjectConfigInput, "systemConfigDir"> = {},
): Effect.Effect<
	Option.Option<ProjectConfigFile>,
	ConfigReadError,
	OkfitConfigFile | FileSystem.FileSystem | Path.Path | AppDirs | Xdg
> =>
	Effect.gen(function* () {
		const okfitConfigFile = yield* OkfitConfigFile;
		const sources = yield* okfitConfigFile.discover;
		const source = sources[0];
		if (source === undefined) return Option.none();
		const below =
			source.resolver === "explicit"
				? yield* OkfitConfigFile.use((machine) => machine.discover).pipe(
						Effect.provide(options.systemConfigDir === undefined ? MACHINE_TIERS : machineConfigLayer(options)),
					)
				: sources.slice(1);
		// A user-level or system config can only withhold: its `allow_code = false` holds profile code on this machine, whatever
		// the project says. Its `true` grants nothing, and is noted only to be reported.
		const machine = below.filter((other) => tierOfResolver(other.resolver) !== "project");
		const refusing = machine.find((other) => other.value.profiles?.allow_code === false);
		const ignored = yield* otherFiles(
			source.path,
			machine.filter((other) => other.value.profiles?.allow_code === true).map((other) => other.path),
		);
		const noPlugins = machine.find((other) => other.value.load_plugins === false);
		const declaring = yield* otherFiles(
			source.path,
			machine.filter((other) => other.value.plugins !== undefined).map((other) => other.path),
		);
		return Option.some({
			path: source.path,
			resolver: source.resolver,
			...(source.match?.dir !== undefined ? { dir: source.match.dir } : {}),
			value: source.value,
			...(refusing === undefined ? {} : { refusedBy: refusing.path }),
			...(ignored.length === 0 ? {} : { allowCodeIgnoredIn: ignored }),
			...(noPlugins === undefined ? {} : { pluginsRefusedBy: tierOfResolver(noPlugins.resolver) }),
			...(declaring.length === 0 ? {} : { pluginsIgnoredIn: declaring }),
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
	Option.Option<LocalConfigFile>,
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
 * The local override read for what it withholds alone (`--no-local`): its content and grants are dropped (`refusalsOnly`),
 * and a file that cannot be read does not fail the command, which is what the flag is for, but withholds profile code
 * (`unreadable`), since nothing is known about what it forbids.
 *
 * @internal
 */
export const readWithheldLocalFile = (
	projectFilePath: string,
): Effect.Effect<Option.Option<LocalConfigFile>, never, FileSystem.FileSystem | Path.Path> =>
	readLocalConfigFile(projectFilePath).pipe(
		Effect.map(Option.map((found): LocalConfigFile => ({ ...found, refusalsOnly: true }))),
		Effect.catch(() =>
			Effect.succeed(
				Option.some<LocalConfigFile>({
					path: localConfigPath(projectFilePath),
					value: { extensions: {} },
					refusalsOnly: true,
					unreadable: true,
				}),
			),
		),
	);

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
 * (K-12). Reads no config file; it asks the file system only where the config sits (whether it lies in the working repository).
 *
 * @internal
 */
export const resolveProjectConfigFrom = (
	input: ResolveProjectConfigInput,
	file: Option.Option<ProjectConfigFile>,
	found: Option.Option<LocalConfigFile>,
): Effect.Effect<
	ResolvedProjectConfig,
	never,
	Path.Path | FileSystem.FileSystem | Digest.Digest | ProfileResolver | PluginResolver | Git
> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const discoveredSource = Option.getOrUndefined(file);
		const fileConfig: OkfitConfig = discoveredSource === undefined ? { extensions: {} } : discoveredSource.value;
		const discoveredPath = discoveredSource === undefined ? undefined : path.resolve(input.cwd, discoveredSource.path);
		// A file read for its refusals alone (`--no-local`) is no source: its content and its grants are not in the config.
		const local = Option.filter(found, (file) => file.refusalsOnly !== true);
		// A local file that git tracks is no longer private to this machine: a clone brings it, so its grants count for
		// nothing, as under `--no-local`, while the rest of it applies and a refusal in it still holds. Git is asked only
		// when the file grants something. It fails closed: "not a repository" is a real "not tracked", but a question git cannot
		// answer (git missing, the directory refused) counts as tracked, so no grant runs on a guess.
		const tracking: Tracking =
			Option.isSome(local) && grantsOf(local.value.value) ? yield* trackingOf(local.value.path) : "untracked";
		const localTracked = tracking !== "untracked";
		const localConfig: Option.Option<OkfitConfig> = Option.map(local, (file) =>
			localTracked ? withoutGrants(file.value) : file.value,
		);
		const withheld: Option.Option<OkfitConfig> = Option.map(found, (file) => file.value);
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
		// Code is off unless the project's config says `allow_code = true`, and `false` wins: the ordinary merge lets the local
		// file's `true` override a tracked `false`, so the stricter setting is taken from the files themselves, and a
		// user-level or system config's `false` (`refusedBy`) counts as a machine-wide refusal. A config outside the project
		// grants nothing.
		const ownsProject = projectTier || discoveredSource === undefined;
		const refusedBy = discoveredSource?.refusedBy;
		// A host that runs the front end in a restricted mode holds all profile code, whatever any config says.
		const hostHeld = (yield* HostRestriction).reason();
		const refused =
			ownsProject &&
			(hostHeld !== undefined ||
				fileConfig.profiles?.allow_code === false ||
				refusedBy !== undefined ||
				Option.exists(found, (file) => file.unreadable === true || file.value.profiles?.allow_code === false));
		const codeSwitchedOff = ownsProject && (refused || overlaid.profiles?.allow_code !== true);
		const effectiveFile: OkfitConfig = !ownsProject
			? Struct.omit(overlaid, ["profiles", "plugins"])
			: refused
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
		// A profile the config names resolves from where that config sits, never from `--root`: the flag moves the project
		// the command acts on, and a config in one place must not run the code of another.
		const configRoot = resolveProjectRoot({
			pathArg: Option.none(),
			explicitConfigPath: input.explicitConfigPath,
			discovered,
			cwd: input.cwd,
			path,
		});
		// A config found by walking up to an ancestor directory is not the working repository's, and one another user planted
		// is not the user's: neither can run profile code.
		const judgement: WorkingRepositoryJudgement = ownsProject
			? yield* judgeWorkingRepository(input.cwd, judgedConfigFiles(loaded))
			: { owner: undefined, gitRoot: undefined, held: undefined, grant: grantsNothing(input.cwd) };
		const { grant } = judgement;
		// The file named in the finding that says why profile code did not run: relative to the project root, and cleaned.
		const shown = (file: string): string => {
			const relative = path.relative(projectRoot, file);
			return untrustedLine(
				relative === "" || relative.startsWith("..") || path.isAbsolute(relative) ? path.basename(file) : relative,
			);
		};
		const trackedGrantsNothing =
			localTracked && Option.exists(local, (file) => file.value.profiles?.allow_code === true);
		const codeOffWhy: { readonly reason: HeldReason; readonly because: string } | undefined = !codeSwitchedOff
			? undefined
			: hostHeld !== undefined
				? {
						reason: "host",
						because: `${untrustedLine(hostHeld)}, which holds profile code (trust the workspace to run it)`,
					}
				: fileConfig.profiles?.allow_code === false
					? {
							reason: "config-false",
							because: `[profiles] allow_code is false in ${shown(discoveredPath ?? discoveredSource?.path ?? "")}`,
						}
					: Option.exists(found, (file) => file.unreadable === true || file.value.profiles?.allow_code === false)
						? {
								reason: "config-false",
								because: Option.match(found, {
									onNone: () => "[profiles] allow_code is false in the project's config",
									onSome: (file) =>
										file.unreadable === true
											? `${shown(file.path)} could not be read, so it is not known whether it forbids profile code`
											: `[profiles] allow_code is false in ${shown(file.path)}`,
								}),
							}
						: refusedBy !== undefined
							? {
									reason: "config-false",
									because: `[profiles] allow_code is false in the user-level config ${untrustedLine(refusedBy)}, which holds profile code on this machine`,
								}
							: trackedGrantsNothing
								? {
										reason: "config-unset",
										because:
											tracking === "unknown"
												? `[profiles] allow_code = true in ${shown(Option.getOrThrow(local).path)} grants nothing, because git could not say whether that file is tracked (git is missing or refused the directory); set it in the project's okfit.toml, or fix git, to run profile code`
												: `[profiles] allow_code = true in ${shown(Option.getOrThrow(local).path)} grants nothing, because git tracks that file and a clone would bring it; set it in the project's okfit.toml, or untrack the local file, to run profile code`,
									}
								: {
										reason: "config-unset",
										because:
											"[profiles] allow_code is not set, so profile code stays off; set [profiles] allow_code = true in the project's config (okfit.toml or okfit.local.toml) to run it",
									};
		// A grants file that cannot be trusted comes before a hold for ownership: the foreign-owner grant that would lift the
		// ownership hold is itself not to be believed.
		const placed: Omit<CodeHold, "covers"> | undefined =
			discoveredSource === undefined || judgement.held === undefined
				? undefined
				: judgement.heldReason === "owner" && grant.state === "unreadable"
					? { ...unreadableHold(grant), insteadOfOwner: true }
					: heldFor(judgement.heldReason ?? "owner", withForeignOwnerHint(judgement.held, judgement.foreignOwner), {
							foreignOwner: judgement.foreignOwner === true,
						});
		// The switch decides first, then where the config sits and who owns it, then the grants: the repository must be granted on
		// this machine, or the front end's override must cover it.
		const projectHold: Omit<CodeHold, "covers"> | undefined = !ownsProject
			? heldFor(
					"not-project",
					"the config that governs this run is not a project's config, which cannot allow profile code",
				)
			: codeOffWhy !== undefined
				? heldFor(codeOffWhy.reason, codeOffWhy.because)
				: (placed ?? grantHoldOf(grant));
		const inFiles = refusingKey(fileConfig);
		const inWithheld = Option.match(withheld, { onNone: () => undefined, onSome: refusingKey });
		const pluginsOff: string | undefined =
			hostHeld !== undefined
				? `${untrustedLine(hostHeld)}, which holds all plugins (trust the workspace to run them)`
				: inFiles !== undefined
					? `${inFiles} is false in ${shown(discoveredPath ?? "")}`
					: Option.exists(found, (file) => file.unreadable === true)
						? "the local config file could not be read, so it is not known whether it forbids plugins"
						: inWithheld !== undefined
							? `${inWithheld} is false in the local config file`
							: discoveredSource?.pluginsRefusedBy !== undefined
								? `load_plugins is false in the ${discoveredSource.pluginsRefusedBy} config, which holds on this whole machine`
								: refusedBy !== undefined
									? "[profiles] allow_code is false in a user-level or system config, which holds on this whole machine"
									: ownsProject
										? undefined
										: "the config that governs this run is not a project's config";
		const plugins = yield* pluginScopeAt(
			configRoot,
			judgement.gitRoot,
			pluginRun({ off: pluginsOff, within: [], trusted: [], nested: undefined }),
		);
		const {
			config: merged,
			profile,
			profileName,
			profileProse,
			profileFindings,
			profileSources,
			profileHeld,
			profileDigestMatches,
			composition,
			pluginProblems,
		} = yield* mergeWithProfile(
			effectiveFile,
			ownsProject
				? {
						projectRoot: configRoot,
						confineRoot: configRoot,
						code: scopeCodeOf(projectHold),
						owner: judgement.owner,
						grant,
					}
				: NOT_A_PROJECT_CONFIG,
			new Set(),
			() => plugins,
		);
		// When the working directory's owner stood in for the user, a hold for ownership says so.
		const codeHold: CodeHold | undefined =
			projectHold !== undefined
				? { ...projectHold, covers: "project" }
				: profileHeld === undefined
					? undefined
					: {
							...profileHeld,
							...(judgement.ownerNote === undefined || profileHeld.reason !== "owner"
								? {}
								: { because: `${profileHeld.because} (${judgement.ownerNote})` }),
							covers: "profile",
						};
		const bundleRoot = resolveBundleRoot(projectRoot, merged, path);
		return {
			projectRoot,
			bundleRoot,
			configRoot,
			config: merged,
			profile,
			profileName,
			profileProse,
			profileFindings,
			profileSources,
			composition,
			pluginProblems,
			pluginsOff,
			pluginsIgnoredIn: [
				...(!ownsProject && fileConfig.plugins !== undefined && discoveredSource !== undefined
					? [discoveredSource.path]
					: []),
				...(discoveredSource?.pluginsIgnoredIn ?? []),
			],
			discovered,
			configPath: discoveredSource?.path,
			sources: loaded,
			fileConfig,
			localConfig,
			codeHold,
			grant,
			...(profileDigestMatches === undefined ? {} : { profileDigestMatches }),
			allowCodeIgnoredIn: discoveredSource?.allowCodeIgnoredIn ?? [],
			codeOwner: judgement.owner,
			...(judgement.ownerNote === undefined ? {} : { codeOwnerNote: judgement.ownerNote }),
			workingRepository: judgement.gitRoot,
			trustedCheckouts: ownsProject ? trustedCheckoutsOf(fileConfig, localConfig, withheld) : [],
		};
	});

/** Whether `config` grants something: `[profiles] allow_code = true`, or a checkout's `trusted = true`. */
const grantsOf = (config: OkfitConfig): boolean =>
	config.profiles?.allow_code === true ||
	Object.values(config.checkouts ?? {}).some((checkout) => checkout.trusted === true);

/** `config` without its grants: a `true` is dropped and a `false`, which only refuses, stays. */
const withoutGrants = (config: OkfitConfig): OkfitConfig => ({
	...config,
	...(config.profiles?.allow_code === true ? { profiles: Struct.omit(config.profiles, ["allow_code"]) } : {}),
	...(config.checkouts === undefined
		? {}
		: {
				checkouts: Object.fromEntries(
					Object.entries(config.checkouts).map(([name, checkout]) => [
						name,
						checkout.trusted === true ? Struct.omit(checkout, ["trusted"]) : checkout,
					]),
				),
			}),
});

/**
 * The checkouts the project's config trusts, from its files alone: the project file's `trusted = true`, then the local
 * overlay's value over it (a grant or a withdrawal), then what the local file withholds when it is read for its refusals
 * only (`--no-local`): a `trusted = false` there still withdraws, and a `trusted = true` there grants nothing.
 */
const trustedCheckoutsOf = (
	file: OkfitConfig,
	overlay: Option.Option<OkfitConfig>,
	withheld: Option.Option<OkfitConfig>,
): ReadonlyArray<string> => {
	const trusted = new Set<string>();
	const entries = (config: OkfitConfig | undefined) => Object.entries(config?.checkouts ?? {});
	for (const [name, checkout] of entries(file)) if (checkout.trusted === true) trusted.add(name);
	for (const [name, checkout] of entries(Option.getOrUndefined(overlay))) {
		if (checkout.trusted === true) trusted.add(name);
		else if (checkout.trusted === false) trusted.delete(name);
	}
	for (const [name, checkout] of entries(Option.getOrUndefined(withheld))) {
		if (checkout.trusted === false) trusted.delete(name);
	}
	return [...trusted];
};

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
	OkfitConfigFile | ConfigServices
> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const file = yield* readProjectConfigFile(input);
		// The overlay applies only when the winning source is a project file (discovered by the "project" resolver, or
		// named with --config), and sits beside that file. `--no-local` drops what it says and what it grants but reads it
		// all the same, for what it withholds (`allow_code = false`, `trusted = false`): a flag that skips the overlay must
		// not undo a protection written there, and a local file that does not parse still fails the command.
		const projectFilePath = projectFilePathOf(input, file, path);
		const local =
			projectFilePath === undefined
				? Option.none()
				: input.noLocal === true
					? yield* readWithheldLocalFile(projectFilePath)
					: yield* readLocalConfigFile(projectFilePath);
		return yield* resolveProjectConfigFrom(input, file, local);
	}).pipe(Effect.withSpan("ProjectConfig.resolve"));
