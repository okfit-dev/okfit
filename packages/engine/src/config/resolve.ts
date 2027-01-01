import type { ConfigReadError } from "@effected/config-file";
import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { PluginDeclaration } from "@okfit/core";
import { OkfitConfig, OkfitConfigFile, replacedKeyMessages } from "@okfit/core";
import type { PlatformError } from "effect";
import { Console, Effect, FileSystem, Option, Path, Struct } from "effect";
import type { Digest } from "effect/crypto";
import type { ConfigMalformedError } from "../errors.js";
import type { ComposeProblem, Composition, LoadedProfile } from "../plugins/compose.js";
import { compose, pluginNotesOf, qualifiedProfile, reportsProfile } from "../plugins/compose.js";
import type { PluginRequest, PluginRun } from "../plugins/gate.js";
import { pluginRun, refusingKey } from "../plugins/gate.js";
import type { ModuleSourceNote } from "../plugins/moduleFile.js";
import type { PluginOutcome, PluginScope } from "../plugins/resolver.js";
import { PluginResolver } from "../plugins/resolver.js";
import { untrustedLine } from "../render/plainLine.js";
import { withinRoot } from "../validate/repository.js";
import type { DiscoveredConfig } from "./anchor.js";
import { resolveBundleRoot, resolveProjectRoot } from "./anchor.js";
import { HostRestriction } from "./hostRestriction.js";
import { diskIdentity } from "./identity.js";
import { machineConfigLayer } from "./layer.js";
import type { ConfigSourceInfo } from "./local.js";
import { localConfigPath, tierOfResolver } from "./local.js";
import type { Tracking } from "./localTracked.js";
import { trackingOf } from "./localTracked.js";
import { readLocalOverlay } from "./overlay.js";
import type { ProfileProse } from "./prose.js";
import { NO_PROFILE_PROSE, profileProseOf } from "./prose.js";
import type { ConfigServices } from "./services.js";
import type { BundleSetConfigError } from "./set.js";
import { mergeResolvedConfig } from "./severityLayers.js";
import { repositoryAbove } from "./workingRepository.js";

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
export const DEFAULT_PROFILE_NAME: string = OkfitConfig.DEFAULTS.bundle?.profile ?? "none";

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
	/** The module of each plugin the config declares, as it was read: what a front end watches. */
	readonly moduleSources: ReadonlyArray<ModuleSourceNote>;
	/** What the profile and the declared plugins give together, with every declared plugin and what became of it. */
	readonly composition: Composition;
	/** What is wrong with what the config says of its plugins, one that did not load included. @internal */
	readonly pluginProblems: ReadonlyArray<ComposeProblem>;
	/** Why no plugin runs for this project, whichever config declares it (`PluginGate.off`); `undefined` when they may. */
	readonly pluginsOff: string | undefined;
	/** The user-level and system configs, the one that governs included, with a `[plugins]` table: it loads nothing there. */
	readonly pluginsIgnoredIn: ReadonlyArray<string>;
	/** The user-level and system configs below the one that governs that say something in a form no longer read. */
	readonly replacedIn: ReadonlyArray<ReplacedIn>;
	/**
	 * Whether the config that governs is a project's own: the project file, an explicit `--config`, or no file at all. A
	 * user-level or system config governs every project it is read for, so it speaks for none of them.
	 */
	readonly ownsProject: boolean;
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
	/** The real path of the root of the git repository that holds the working directory, when one does. */
	readonly workingRepository: string | undefined;
	/**
	 * The names of the declared checkouts the project's config trusts: `trusted = true` in the project's file or its local
	 * overlay (the overlay's value wins, so it can withdraw that), and a local `trusted = false` withdraws it even under
	 * `--no-local`. Read from those files alone, never from the profile-merged config. Empty when the winning config is not
	 * a project's.
	 */
	readonly trustedCheckouts: ReadonlyArray<string>;
}

/**
 * A machine config that says something in a form no longer read, and what to write instead (`replacedKeyMessages`).
 *
 * @public
 */
export interface ReplacedIn {
	readonly path: string;
	readonly messages: ReadonlyArray<string>;
}

/**
 * The local overlay as {@link resolveProjectConfigFrom} takes it. With `refusalsOnly` (`--no-local`) the file's content and
 * any `trusted = true` are dropped and only what it refuses counts: `load_plugins = false` and `trusted = false`.
 *
 * @internal
 */
export interface LocalConfigFile {
	readonly path: string;
	readonly value: OkfitConfig;
	readonly refusalsOnly?: boolean;
	/** The file could not be read (`--no-local` only): nothing can be said about what it refuses, so no plugin runs. */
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
	 * it from a flag, the environment or a config: whoever moves the system tier lifts its `load_plugins = false`.
	 */
	readonly systemConfigDir?: string;
}

/**
 * `DEFAULTS < the file's profile < the severity layers < the file` (`mergeConfig`): resolves the profile the file names (`bundle.profile`, else the
 * default; `"none"` skips it), warns about an unknown name that is no finding and continues with defaults (K-4), and merges. The one
 * step `resolveProjectConfig` and a mounted bundle's governing config share. `warned` is the unknown names the resolution
 * has warned about: one in it is not told again, and one told now is added. `plugins` says how each plugin `file`
 * declares is asked for, from where, and whether it may run; without it none is. A bare name is
 * one of the profiles okfit ships.
 *
 * @internal
 */
export const mergeWithProfile = (
	file: OkfitConfig,
	warned: Set<string> = new Set(),
	plugins?: (name: string, declaration: PluginDeclaration) => PluginRequest,
): Effect.Effect<
	{
		readonly config: OkfitConfig;
		readonly profile: Option.Option<LoadedProfile>;
		readonly profileName: string;
		/** The strings of `config` the profile wrote and `file` did not override. */
		readonly profileProse: ProfileProse;
		readonly moduleSources: ReadonlyArray<ModuleSourceNote>;
		readonly composition: Composition;
		readonly pluginProblems: ReadonlyArray<ComposeProblem>;
	},
	never,
	PluginResolver | FileSystem.FileSystem | Path.Path | Digest.Digest
> =>
	Effect.gen(function* () {
		const requested = file.bundle?.profile ?? DEFAULT_PROFILE_NAME;
		const requests =
			plugins === undefined
				? []
				: Object.entries(file.plugins ?? {}).map(([name, declared]) => [name, plugins(name, declared)] as const);
		const composed = compose({
			requested,
			builtins: yield* (yield* PluginResolver).builtins,
			declared: Object.fromEntries(requests.map(([name, { declaration }]) => [name, declaration])),
			outcomes: yield* pluginOutcomes(requests),
		});
		const { composition, profile } = composed;
		const bare = requested !== "none" && qualifiedProfile(requested) === undefined;
		if (bare && Option.isNone(profile) && !reportsProfile(composed.problems) && !warned.has(requested)) {
			warned.add(requested);
			yield* Console.error(`warning: unknown profile "${UntrustedText.verbatim(requested)}"; continuing with defaults`);
		}
		const { config: layer } = composition;
		return {
			config: yield* mergeResolvedConfig(layer, file, composition.styles),
			profile,
			profileName: requested,
			// Another author's text all of it, a plugin's as much as a profile's.
			profileProse: layer === undefined ? NO_PROFILE_PROSE : profileProseOf(layer, file),
			moduleSources: pluginNotesOf(composition),
			composition,
			pluginProblems: composed.problems,
		};
	});

/** What the resolver answers for each declared plugin. */
const pluginOutcomes = (requests: ReadonlyArray<readonly [string, PluginRequest]>) =>
	Effect.gen(function* () {
		const { resolve } = yield* PluginResolver;
		const outcomes = new Map<string, PluginOutcome>();
		for (const [name, { declaration, scope }] of requests) {
			outcomes.set(name, yield* resolve(name, declaration, scope));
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
	/** The user-level or system config below the winner that keeps plugins off, which holds everywhere, and the key that does. */
	readonly pluginsRefusedBy?: { readonly tier: ConfigSourceInfo["tier"]; readonly key: string };
	/** The user-level and system configs below the winner with a `[plugins]` table, which loads nothing from there: their paths. */
	readonly pluginsIgnoredIn?: ReadonlyArray<string>;
	/** The user-level and system configs below the winner that say something in a form no longer read. */
	readonly replacedIn?: ReadonlyArray<ReplacedIn>;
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
 * Also finds what the machine's own tiers say of plugins: the refusal (`pluginsRefusedBy`), the declarations that load
 * nothing (`pluginsIgnoredIn`) and what is no longer read (`replacedIn`). Without `--config` they are in the sources discovery returned below the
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
		// A user-level or system config can only refuse: its `load_plugins = false` holds in every project on this machine, and
		// its `true` changes nothing. A file that several tiers reach is told once, and the winner itself never.
		const machine = below.filter((other) => tierOfResolver(other.resolver) !== "project");
		const refusing = machine.flatMap(({ resolver, value }) => {
			const key = refusingKey(value);
			return key === undefined ? [] : [{ tier: tierOfResolver(resolver), key }];
		})[0];
		const messagesOf = new Map(machine.map((other) => [other.path, replacedKeyMessages(other.value)] as const));
		const outdated = yield* otherFiles(
			source.path,
			[...messagesOf].flatMap(([file, messages]) => (messages.length === 0 ? [] : [file])),
		);
		const declaring = yield* otherFiles(
			source.path,
			machine.filter((other) => other.value.plugins !== undefined).map((other) => other.path),
		);
		return Option.some({
			path: source.path,
			resolver: source.resolver,
			...(source.match?.dir !== undefined ? { dir: source.match.dir } : {}),
			value: source.value,
			...(refusing === undefined ? {} : { pluginsRefusedBy: refusing }),
			...(declaring.length === 0 ? {} : { pluginsIgnoredIn: declaring }),
			...(outdated.length === 0
				? {}
				: { replacedIn: outdated.map((path) => ({ path, messages: messagesOf.get(path) ?? [] })) }),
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
 * The local override read for what it refuses alone (`--no-local`): the rest of it is dropped (`refusalsOnly`), and a file
 * that cannot be read does not fail the command, which is what the flag is for, but keeps plugins off (`unreadable`), since nothing is known about what it forbids.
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
	Path.Path | FileSystem.FileSystem | Digest.Digest | PluginResolver | Git
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const discoveredSource = Option.getOrUndefined(file);
		const fileConfig: OkfitConfig = discoveredSource === undefined ? { extensions: {} } : discoveredSource.value;
		const discoveredPath = discoveredSource === undefined ? undefined : path.resolve(input.cwd, discoveredSource.path);
		// A file read for its refusals alone (`--no-local`) is no source: its content is not in the config.
		const local = Option.filter(found, (file) => file.refusalsOnly !== true);
		// A local file that git tracks is no longer private to this machine: a clone brings it, so the checkouts it trusts count
		// for nothing, as under `--no-local`, while the rest of it applies and a refusal in it still holds. Git is asked only when
		// the file trusts one. It fails closed: "not a repository" is a real "not tracked", but a question git cannot answer (git
		// missing, the directory refused) counts as tracked, so no code runs on a guess.
		const tracking: Tracking =
			Option.isSome(local) && trustsCheckout(local.value.value) ? yield* trackingOf(local.value.path) : "untracked";
		const localConfig: Option.Option<OkfitConfig> = Option.map(local, (file) =>
			tracking === "untracked" ? file.value : withoutTrusted(file.value),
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
		// Only a project's config (the project file, its local overlay, or an explicit `--config`) may declare a plugin: a
		// user-tier or system config has no repository, its "project root" being wherever the user stands, so its plugins would
		// be those of a repository it did not choose.
		const projectTier = Option.isSome(input.explicitConfigPath) || discoveredSource?.resolver === "project";
		const overlaid: OkfitConfig = Option.match(localConfig, {
			onNone: () => fileConfig,
			onSome: (overlay) => OkfitConfig.merge(fileConfig, overlay),
		});
		const ownsProject = projectTier || discoveredSource === undefined;
		// A host that runs the front end in a restricted mode holds all plugins, whatever any config says.
		const hostHeld = (yield* HostRestriction).reason();
		const effectiveFile: OkfitConfig = ownsProject ? overlaid : Struct.omit(overlaid, ["plugins"]);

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
		// A plugin the config declares resolves from where that config sits, never from `--root`: the flag moves the project
		// the command acts on, and a config in one place must not run the code of another.
		const configRoot = resolveProjectRoot({
			pathArg: Option.none(),
			explicitConfigPath: input.explicitConfigPath,
			discovered,
			cwd: input.cwd,
			path,
		});
		const workingRepository = ownsProject
			? yield* fs.realPath(input.cwd).pipe(
					Effect.flatMap(repositoryAbove),
					Effect.orElseSucceed(() => undefined),
				)
			: undefined;
		// In a repository the search for a config stops at its root. Outside one it goes on up into directories that may be
		// anybody's, so a config found above the one the search began in (`--root`, else where okfit runs), which nobody
		// named, runs no code.
		const searchedFrom = Option.getOrElse(input.pathArg, () => input.cwd);
		const foundAbove =
			discoveredSource?.resolver === "project" &&
			Option.isNone(input.explicitConfigPath) &&
			!(yield* sameDirectory(configRoot, searchedFrom)) &&
			(yield* outsideRepositories(searchedFrom));
		// The file named in the finding that says why no plugin ran: relative to the project root, and cleaned.
		const shown = (file: string): string => {
			const relative = path.relative(projectRoot, file);
			return untrustedLine(
				relative === "" || relative.startsWith("..") || path.isAbsolute(relative) ? path.basename(file) : relative,
			);
		};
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
								? `${discoveredSource.pluginsRefusedBy.key} is false in the ${discoveredSource.pluginsRefusedBy.tier} config, which holds on this whole machine`
								: foundAbove
									? "the config is in a directory above the one okfit looked in, outside any git repository: run okfit in that directory, or name the file with --config"
									: ownsProject
										? undefined
										: "the config that governs this run is not a project's config";
		const plugins = yield* pluginScopeAt(
			configRoot,
			workingRepository,
			pluginRun({ off: pluginsOff, within: [], trusted: [], nested: undefined }),
		);
		const {
			config: merged,
			profile,
			profileName,
			profileProse,
			moduleSources,
			composition,
			pluginProblems,
		} = yield* mergeWithProfile(effectiveFile, new Set(), (_, declaration) => ({ declaration, scope: plugins }));
		const bundleRoot = resolveBundleRoot(projectRoot, merged, path);
		return {
			projectRoot,
			bundleRoot,
			configRoot,
			config: merged,
			profile,
			profileName,
			profileProse,
			moduleSources,
			composition,
			pluginProblems,
			pluginsOff,
			pluginsIgnoredIn: [
				...(!ownsProject && fileConfig.plugins !== undefined && discoveredSource !== undefined
					? [discoveredSource.path]
					: []),
				...(discoveredSource?.pluginsIgnoredIn ?? []),
			],
			replacedIn: discoveredSource?.replacedIn ?? [],
			ownsProject,
			discovered,
			configPath: discoveredSource?.path,
			sources: loaded,
			fileConfig,
			localConfig,
			workingRepository,
			trustedCheckouts: ownsProject ? trustedCheckoutsOf(fileConfig, localConfig, withheld) : [],
		};
	});

/** Whether two directories are one, by real path; one that cannot be read is no other. */
const sameDirectory = (a: string, b: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		return (yield* fs.realPath(a)) === (yield* fs.realPath(b));
	}).pipe(Effect.orElseSucceed(() => false));

/** Whether no git repository holds `directory`; one that cannot be inspected counts as outside, so no code runs on a guess. */
const outsideRepositories = (directory: string) =>
	Effect.gen(function* () {
		const real = yield* (yield* FileSystem.FileSystem).realPath(directory);
		return (yield* repositoryAbove(real)) === undefined;
	}).pipe(Effect.orElseSucceed(() => true));

/** Whether `config` trusts a checkout. */
const trustsCheckout = (config: OkfitConfig): boolean =>
	Object.values(config.checkouts ?? {}).some((checkout) => checkout.trusted === true);

/** `config` without the checkouts' `trusted = true`: a `false`, which only refuses, stays. */
const withoutTrusted = (config: OkfitConfig): OkfitConfig => ({
	...config,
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
 * overlay's value over it, then what the local file refuses when it is read for its refusals
 * only (`--no-local`): a `trusted = false` there still withdraws, and a `trusted = true` there counts for nothing.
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
		// named with --config), and sits beside that file. `--no-local` drops what it says but reads it
		// all the same, for what it refuses (`load_plugins = false`, `trusted = false`): a flag that skips the overlay must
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
