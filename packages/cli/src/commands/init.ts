import { CliExit, CliTheme } from "@effected/cli-kit";
import { Git } from "@effected/git";
import { GlobPattern } from "@effected/glob";
import { OKF_SPEC_VERSION, OkfitConfig, OkfitConfigFile, SCHEMA_DIRECTIVE } from "@okfit/core";
import type { LoadedProfile, RenderedDiagnostic, ScaffoldLayout, ScaffoldOptions } from "@okfit/engine";
import {
	CONFIG_RELATIVE_PATH,
	InitOverwriteError,
	Now,
	ProfileResolver,
	collect,
	configValue,
	describesOwnBundle,
	enclosingCheckout,
	ensureLocalConfigIgnored,
	files,
	foldCheckFailures,
	forDiagnostics,
	knowledgeRepoTargets,
	ownNameFromDirectory,
	projectFrom,
	provideConfig,
	repositoryTrustFor,
	resolveBundleRoot,
	resolveProjectConfig,
	resolveProjectRoot,
	run,
	targetPaths,
} from "@okfit/engine";
import { GitHistory } from "@okfit/profiles";
import { Console, DateTime, Effect, FileSystem, Layer, Option, Path, Result } from "effect";
import { Command, Flag } from "effect/cli";
import { configFlag } from "../internal/bundle-flag.js";
import { printEnclosingNote } from "../internal/bundle-set.js";
import {
	InitAddBundleError,
	InitNestedError,
	InitReadOnlyCheckoutError,
	InitUsageError,
} from "../internal/init-usage.js";
import { placeInitTargets } from "../internal/initBoundary.js";
import { refuseLinkedTargets } from "../internal/initLinks.js";
import type { InitConfigLocation } from "../internal/initWizard.js";
import { INIT_CONFIG_LOCATIONS, InitBundleDirError, checkBundleDir, initWizard } from "../internal/initWizard.js";
import { rootFlag } from "../internal/root.js";
import type { Counts } from "../render/human.js";
import { displayRoot, human, summary } from "../render/human.js";
import { oneLine } from "../render/text.js";

/**
 * K-3: `Flag.String`, deliberately not `Flag.Literals` against
 * the resolver's built-in names — an unrecognised name is a
 * CLI-rendered warning (K-4), matching `ProfileResolver.resolve`'s own `Option.none`
 * contract (P-38), not a parser-level `CliError.InvalidValue`.
 */
const profileFlag = Flag.String("profile").pipe(
	Flag.optional,
	Flag.withDescription(
		"profile to scaffold with (default: the config's bundle.profile or software-project; prompted for when interactive)",
	),
);

/** `--bundle <dir>`: project-relative; validated by the wizard before anything else (usage error, exit 64). */
const bundleFlag = Flag.String("bundle").pipe(
	Flag.optional,
	Flag.withDescription(
		"bundle directory, relative to the project root (default: the config's bundle.path or okf; prompted for when interactive)",
	),
);

/** `--config-location`: where the config file is written, one of the three discovered names (C-1). */
const configLocationFlag = Flag.Literals("config-location", INIT_CONFIG_LOCATIONS).pipe(
	Flag.optional,
	Flag.withDescription("where to write the config file (default: .config/okfit.toml; prompted for when interactive)"),
);

/** `--knowledge-repo`: scaffold the root config of a repository that holds bundles and none of its own. */
const knowledgeRepoFlag = Flag.Boolean("knowledge-repo").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"scaffold a knowledge repository: a root okfit.toml that discovers the bundle in each top-level directory, and no bundle",
	),
);

/** `--add-bundle`: add a bundle to a knowledge repository, rooted at its own `<name>/okfit.toml`. */
const addBundleFlag = Flag.String("add-bundle").pipe(
	Flag.optional,
	Flag.withDescription(
		"add a bundle to a knowledge repository: scaffold <name>/ as its own project with <name>/okfit.toml (the root config must discover it)",
	),
);

/**
 * Refuses flags that cannot be combined, before anything is read or written: `--knowledge-repo` describes no bundle
 * and cannot be placed by `--config`, and `--add-bundle` fixes the bundle directory and its config location itself.
 *
 * @internal
 */
export const checkFlags = (input: InitInput): Effect.Effect<void, InitUsageError> => {
	const described: ReadonlyArray<readonly [string, boolean]> = [
		["--profile", Option.isSome(input.profile)],
		["--bundle", Option.isSome(input.bundle)],
		["--config-location", Option.isSome(input.configLocation)],
	];
	const clash = (flag: string, others: ReadonlyArray<readonly [string, boolean]>) => {
		const found = others.find(([, present]) => present);
		return found === undefined ? Effect.void : Effect.fail(new InitUsageError({ flag, other: found[0] }));
	};
	if (input.knowledgeRepo) {
		return clash("--knowledge-repo", [
			...described,
			["--add-bundle", Option.isSome(input.addBundle)],
			["--config", Option.isSome(input.config)],
		]);
	}
	// `--config` is fine here: it names the knowledge repository's root config, which discovery would find anyway.
	return Option.isSome(input.addBundle) ? clash("--add-bundle", described.slice(1)) : Effect.void;
};

/**
 * Stands in for the profile's config when the resolver answers `None`.
 * `OkfitConfig.merge` only visits `Object.keys(override)`
 * (`CORE/OkfitConfig.ts:229-245`), so merging this in leaves every other key
 * at the base's value — it exists only to satisfy `merge`'s signature.
 */
const NO_PROFILE_CONFIG: OkfitConfig = { extensions: {} };

/**
 * `bundle` and `bundle.profile`/`bundle.path` are all `optionalKey` in the
 * schema (`CORE/OkfitConfig.ts`), so the type checker sees `string |
 * undefined` two levels deep even though `OkfitConfig.DEFAULTS` always sets
 * both at runtime — the same `??` fallback `commands/validate.ts`'s own
 * `DEFAULT_PROFILE_NAME` uses.
 */
const DEFAULT_PROFILE_NAME: string = (() => {
	const profile = OkfitConfig.DEFAULTS.bundle?.profile;
	return typeof profile === "string" ? profile : "software-project";
})();

/** See {@link DEFAULT_PROFILE_NAME}. */
const DEFAULT_BUNDLE_PATH: string = OkfitConfig.DEFAULTS.bundle?.path ?? "okf";

/** The `[layout]` a loaded profile's manifest declares, when it declares one. */
const layoutOf = (profile: Option.Option<LoadedProfile>): Option.Option<ScaffoldLayout> =>
	Option.flatMapNullishOr(profile, (resolved) => resolved.manifest.layout);

const countsOf = (diagnostics: ReadonlyArray<RenderedDiagnostic>, concepts: number): Counts => ({
	errors: diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
	warnings: diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length,
	info: diagnostics.filter((diagnostic) => diagnostic.severity === "info").length,
	concepts,
});

/**
 * `okfit init [--root <dir>] [--profile <name>] [--bundle <dir>] [--config-location <name>]
 * [--knowledge-repo | --add-bundle <name>] [--config <file>]` (K-2, K-3; no `--format`, human output only, K-6).
 *
 * Interactive runs prompt (the kit's Ink screens, `initWizard`) for each of
 * profile, bundle directory and config location whose flag was not given;
 * every prompt happens after discovery and before any write (step 4), so a
 * cancel exits 130 with nothing written.
 *
 * Handler order, fixed by the contract:
 *
 *  1. `cwd = process.cwd()`; `discoveryCwd = Option.getOrElse(path, () => cwd)`.
 *  2. `provideConfig({ explicitConfigPath: config, discoveryCwd })` wraps
 *     everything from step 3 on, identical to `validate`'s own pre-flight
 *     (K-57).
 *  3. `sources = yield* (yield* OkfitConfigFile).discover`; the winner is
 *     `sources[0]`. A winner that is a project config anchored above the directory being initialised refuses the run
 *     (exit 64) unless `--root`/`--config` was given (see `nestedProject`); any shadowing is noted on stderr after the success lines.
 *  4. `profileName = Option.getOrElse(input.profile, () =>
 *     fileConfig.bundle?.profile ?? DEFAULTS.bundle.profile)` (K-3, the one
 *     difference from `validate`'s step 4), then `--bundle`/`--config-location`
 *     likewise, all three through `initWizard`. the resolver resolves `profileName`.
 *     `None` and `profileName !== "none"` warns (K-4); `"none"` is silent.
 *  5. `merged = OkfitConfig.merge(OkfitConfig.merge(DEFAULTS, profileConfig),
 *     fileConfig)`, `profileConfig` falling back to `NO_PROFILE_CONFIG` when
 *     no profile resolved.
 *  6. `projectRoot`/`bundleRoot` via `@okfit/engine`'s `config/anchor.ts`; `now = yield* Now`;
 *     `layout` is the resolved profile's `[layout]`, else the default
 *     profile's, resolved the same way.
 *  7. `paths = targetPaths(...)`; every path stat-ed; ANY existing fails
 *     with `InitOverwriteError` before a single byte is written (K-28).
 *  8. `mkdir -p` every target's parent, THEN write `configValue(...)`
 *     through `OkfitConfigFile.write` and every `files(...)` entry through
 *     `fs.writeFileString` — `OkfitConfigFile.write` deliberately does not
 *     create its parent (`CF/index.d.ts:517-521`), and `save` is unusable
 *     here since it targets the XDG `defaultPath`, which K-14 forbids.
 *  9. `Console.log` the K-51 success line, then make the project's `.gitignore` ignore the local config files
 *     (`ensureLocalConfigIgnored`; a skipped step is a stderr warning).
 * 10. self-validate (K-29): `run({ root: bundleRoot, projectRoot, config: merged,
 *     profile, now })` over the bundle just written, rendered exactly as
 *     `validate --format human` does, `CliExit.set` to its
 *     `forDiagnostics` result. The handler SUCCEEDS (K-7); the failure path
 *     is only `InitOverwriteError` at step 7, or an infrastructure error
 *     that already carries its own `[Runtime.errorExitCode]`.
 *
 * The handler body is parameterised on `cwd` so tests can drive it against a temp project.
 *
 * @public
 */
export const initProgram = (input: InitInput, cwd: string) =>
	Effect.gen(function* () {
		yield* checkFlags(input);
		// A bad name is refused before any config or disk is read.
		const addBundleName = Option.isSome(input.addBundle) ? yield* bundleDirOf(input.addBundle.value) : "";
		const discoveryCwd = Option.getOrElse(input.root, () => cwd);

		yield* provideConfig({ explicitConfigPath: input.config, discoveryCwd })(
			Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				const sources = yield* configFile.discover;
				const winner = sources[0];
				const fileConfig: OkfitConfig = winner === undefined ? { extensions: {} } : winner.value;
				// Before any prompt or write: a run below an existing project is refused unless `--root`/`--config` chose it.
				const shadowed = yield* nestedProject({ input, winner, directory: discoveryCwd, cwd });

				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				/** The root the winning config anchors (or `--root`, `--config` name), wherever the run started. */
				const anchoredRoot = () =>
					resolveProjectRoot({
						pathArg: input.root,
						explicitConfigPath: input.config,
						discovered:
							winner === undefined ? Option.none() : Option.some({ path: winner.path, resolver: winner.resolver }),
						cwd,
						path,
					});

				// A checkout is a repository of its own, so discovery does not see the project that declares it: say so before writing.
				const enclosing = yield* enclosingCheckout({ projectRoot: anchoredRoot() });
				if (
					Option.isSome(enclosing) &&
					enclosing.value.readOnlyBy !== undefined &&
					!enclosing.value.ownConfig &&
					winner?.resolver !== "project" &&
					Option.isNone(input.root) &&
					Option.isNone(input.config)
				) {
					return yield* new InitReadOnlyCheckoutError({
						checkout: enclosing.value.readOnlyBy.name,
						config: enclosing.value.readOnlyBy.config,
					});
				}
				yield* printEnclosingNote(anchoredRoot(), { cwd, noLocal: false });

				if (input.knowledgeRepo) {
					const projectRoot = anchoredRoot();
					const { file, paths } = knowledgeRepoTargets(projectRoot);
					// The repository holds no bundle: its root stands in for the bundle root the boundary rule places.
					yield* placeInitTargets({
						projectRoot,
						bundleName: ownNameFromDirectory(projectRoot, path),
						bundleRoot: projectRoot,
						written: [file.path, path.join(projectRoot, ".gitignore")],
						statted: paths.filter((target) => target !== file.path),
						resolve: { pathArg: input.root, explicitConfigPath: input.config, cwd },
					});
					yield* refuseLinkedTargets(projectRoot, paths, cwd);
					const existing = yield* existingOf(paths);
					if (existing.length > 0) return yield* new InitOverwriteError({ paths: existing, cwd });
					yield* fs.makeDirectory(projectRoot, { recursive: true });
					yield* fs.writeFileString(file.path, file.contents);
					yield* Console.log(`Initialized a knowledge repository at ${displayRoot(cwd, projectRoot)}`);
					yield* reportGitignore(cwd, projectRoot);
					yield* reportShadow(shadowed);
					return;
				}

				// Every prompt happens here, before any write: a cancel (exit 130)
				// leaves the disk untouched. A setting given as a flag is never
				// prompted for; a non-interactive run takes the defaults.
				// `--add-bundle` places the bundle under the root the winning config anchors, wherever the run started.
				const knowledgeRoot = Option.isSome(input.addBundle)
					? yield* requireKnowledgeRepository({ input, name: addBundleName, winner, cwd })
					: undefined;
				const defaultBundle = fileConfig.bundle?.path ?? DEFAULT_BUNDLE_PATH;
				const resolver = yield* ProfileResolver;
				const answers = yield* initWizard(
					{
						profile: input.profile,
						// `--add-bundle` roots the bundle at its own directory: `.` in `<name>/okfit.toml`, never prompted for.
						bundle: Option.isSome(input.addBundle) ? Option.some(addBundleName) : input.bundle,
						location: Option.isSome(input.addBundle) ? Option.some("okfit.toml" as const) : input.configLocation,
					},
					{
						// A profile named by a table (a path or a package) is no name the built-in list offers: init scaffolds with the default.
						profile: typeof fileConfig.bundle?.profile === "string" ? fileConfig.bundle.profile : DEFAULT_PROFILE_NAME,
						bundle: defaultBundle,
						location: CONFIG_RELATIVE_PATH,
					},
					resolver.names,
				);
				const profileName = answers.profile;
				// The engine's resolver is the one place a profile name becomes a loaded profile: its config and its layout.
				const loaded = profileName === "none" ? Option.none() : yield* resolver.resolve(profileName);
				if (Option.isNone(loaded) && profileName !== "none") {
					yield* Console.error(`warning: unknown profile "${profileName}"; continuing with defaults`);
				}

				const profileConfig = Option.match(loaded, {
					onNone: () => NO_PROFILE_CONFIG,
					onSome: (resolved) => resolved.config,
				});
				const mergedBase = OkfitConfig.merge(OkfitConfig.merge(OkfitConfig.DEFAULTS, profileConfig), fileConfig);
				// The chosen bundle directory wins over every layer: it flows into the
				// bundle root, the written config's `bundle.path`, and the self-validate.
				const bundlePath = Option.isSome(input.addBundle) ? "." : answers.bundle;
				const merged: OkfitConfig = { ...mergedBase, bundle: { ...mergedBase.bundle, path: bundlePath } };

				const repositoryRoot = knowledgeRoot ?? anchoredRoot();
				// A bundle added with `--add-bundle` is its own project, one directory below the repository's root.
				const projectRoot = Option.isSome(input.addBundle) ? path.join(repositoryRoot, addBundleName) : repositoryRoot;
				const bundleRoot = resolveBundleRoot(projectRoot, merged, path);
				const now = yield* Now;

				// A profile that resolved gives its own layout; with none (or an unknown name, or a manifest with no `[layout]`) the
				// bundle starts with the default profile's, and with nothing at all it starts with no directory.
				const layout: ScaffoldLayout = yield* Option.match(layoutOf(loaded), {
					onSome: Effect.succeed,
					onNone: () =>
						Effect.map(resolver.resolve(DEFAULT_PROFILE_NAME), (fallback) =>
							Option.getOrElse(layoutOf(fallback), (): ScaffoldLayout => ({ directories: [] })),
						),
				});

				// `project.md` goes through the `Project` scaffold of the resolved config when it declares one (the default
				// profile does, and its text is the built-in template's, byte for byte). A scaffold that cannot make the file is
				// said once, after the success line, and the built-in text is written.
				const projectTitle = path.basename(projectRoot);
				const rendered = Option.getOrUndefined(projectFrom(merged, projectTitle, now));
				const project = rendered !== undefined && Result.isSuccess(rendered) ? rendered.success : undefined;
				const scaffoldRefusal = rendered !== undefined && Result.isFailure(rendered) ? rendered.failure : undefined;

				const scaffoldOptions: ScaffoldOptions = {
					projectRoot,
					bundleRoot,
					layout,
					profileName,
					projectTitle,
					today: DateTime.formatIso(now).slice(0, 10),
					okfVersion: merged.okf_version ?? OKF_SPEC_VERSION,
					...(project === undefined ? {} : { project }),
				};

				const paths = targetPaths(scaffoldOptions);
				// `targetPaths` names all three config locations so the overwrite
				// check sees any of them; only the chosen one is written, so only
				// its parent is created (no stray `.config/` beside `okfit.toml`).
				const configTargets = new Set(INIT_CONFIG_LOCATIONS.map((location) => `${projectRoot}/${location}`));
				const written = [...paths.filter((target) => !configTargets.has(target)), `${projectRoot}/${answers.location}`];

				// The checkout boundary, before anything below is stat'ed or written: a target that a declared checkout's
				// link leads out of, or that a read checkout contains, is refused (exit 64) and nothing is written.
				const placement = yield* placeInitTargets({
					projectRoot,
					bundleName: merged.bundle?.name ?? ownNameFromDirectory(bundleRoot, path),
					bundleRoot,
					written: [...written, path.join(projectRoot, ".gitignore")],
					statted: paths.filter((target) => !written.includes(target)),
					resolve: { pathArg: input.root, explicitConfigPath: input.config, cwd },
				});

				yield* refuseLinkedTargets(projectRoot, paths, cwd);
				const existing = yield* existingOf(paths);
				if (existing.length > 0) {
					return yield* new InitOverwriteError({ paths: existing, cwd });
				}

				for (const target of written) {
					yield* fs.makeDirectory(path.dirname(target), { recursive: true });
				}

				// The `#:schema` directive rides `write`'s `header` option (C-10, C-22;
				// effected#650): the service emits it verbatim ahead of the document,
				// and because SCHEMA_DIRECTIVE already ends in a newline nothing is
				// added between them, so the bytes match the hand-prepended form.
				yield* configFile.write(configValue({ ...scaffoldOptions, bundlePath }), `${projectRoot}/${answers.location}`, {
					header: SCHEMA_DIRECTIVE,
				});

				const scaffoldFiles = yield* files(scaffoldOptions);
				for (const file of scaffoldFiles) {
					yield* fs.writeFileString(file.path, file.contents);
				}

				yield* Console.log(`Initialized ${displayRoot(cwd, bundleRoot)} with the ${profileName} profile`);
				if (scaffoldRefusal !== undefined) {
					// The scaffold took the project directory's name as the title: when it is that value the scaffold refuses, the
					// scaffold is not at fault, so the note says whose text it was.
					const cause =
						scaffoldRefusal._tag === "ScaffoldOptionInvalid" && scaffoldRefusal.value === projectTitle
							? "the Project scaffold was not used, because the project directory's name cannot be a title"
							: "the Project scaffold could not make project.md";
					yield* Console.error(`note: ${cause} (${oneLine(scaffoldRefusal.message)}); wrote the built-in project.md`);
				}

				yield* reportGitignore(cwd, projectRoot);
				yield* reportShadow(shadowed);

				// The git trust the self-validate's reads run under comes from where the boundary step placed the bundle: the
				// consumer's own repository gets the pin form, a declared checkout stays strict.
				const result = yield* run({ root: bundleRoot, projectRoot, config: merged, profile: loaded, now }).pipe(
					repositoryTrustFor(placement),
					Effect.provide(Layer.mergeAll(Git.layer, GitHistory.layer)),
				);
				const diagnostics = foldCheckFailures(
					collect(result.report.conformance, result.report.lint, result.profileDiagnostics),
				);
				const theme = yield* CliTheme;
				for (const line of human(diagnostics, { paint: theme.paint })) {
					yield* Console.log(line);
				}
				yield* Console.error(summary(countsOf(diagnostics, result.bundle.concepts.size), displayRoot(cwd, bundleRoot)));
				yield* CliExit.set(forDiagnostics(diagnostics));
			}),
		);
	});

/**
 * What a new project config shadows, when it is written below an existing PROJECT-tier config (never a user or system
 * one), as `{ config, root }` with real paths; `undefined` when it shadows nothing. Without `--root` and `--config`, a
 * run whose discovery finds a project config anchored above the directory being initialised is refused (exit 64).
 * Discovery stops at the root of the repository that holds the directory, so a directory that is its own repository, or
 * lies in one below the existing project, is a separate project: nothing is found, refused or shadowed.
 * `--root` and `--config` name where they work, so they never refuse; `--config` runs no upward discovery of its own, so what the config it implies shadows is looked up from
 * that directory. `--add-bundle` writes a bundle's own config inside a knowledge repository by design and is exempt.
 * A config in the directory itself is not nesting: the overwrite refusal owns that case.
 */
const nestedProject = (options: {
	readonly input: InitInput;
	readonly winner:
		| {
				readonly path: string;
				readonly resolver: string;
				readonly value: OkfitConfig;
				readonly match?: { readonly dir?: string } | undefined;
		  }
		| undefined;
	readonly directory: string;
	readonly cwd: string;
}) =>
	Effect.gen(function* () {
		const { input, winner, directory, cwd } = options;
		if (Option.isSome(input.addBundle)) return undefined;
		const path = yield* Path.Path;
		if (Option.isSome(input.config)) {
			const target = resolveProjectRoot({
				pathArg: input.root,
				explicitConfigPath: input.config,
				discovered: Option.none(),
				cwd,
				path,
			});
			const above = yield* projectConfigAbove(target, path);
			return above === undefined ? undefined : { config: yield* realPathOf(above), root: yield* realPathOf(target) };
		}
		if (winner === undefined || winner.resolver !== "project") return undefined;
		const projectRoot = winner.match?.dir;
		if (projectRoot === undefined || path.resolve(projectRoot) === path.resolve(directory)) return undefined;
		const config = yield* realPathOf(winner.path);
		const root = yield* realPathOf(directory);
		if (Option.isNone(input.root)) {
			return yield* new InitNestedError({
				config,
				projectRoot: yield* realPathOf(projectRoot),
				directory: root,
				knowledgeRepository: winner.value.bundle === undefined && winner.value.bundle_set !== undefined,
			});
		}
		return { config, root };
	});

/** The targets that already exist: init writes nothing when any does. */
const existingOf = (targets: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const existing: Array<string> = [];
		for (const target of targets) {
			if (yield* fs.exists(target)) existing.push(target);
		}
		return existing;
	});

/** The path with links resolved, or as given when it cannot be (so every printed path has one form). */
const realPathOf = (target: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		return yield* fs.realPath(target).pipe(Effect.orElseSucceed(() => target));
	});

/**
 * The project config an upward discovery from `dir`'s parent finds, if it is a project-tier one: what a config in `dir`
 * shadows. None when `dir` is a repository root itself, where a discovery that starts at or below it stops.
 */
const projectConfigAbove = (dir: string, path: Path.Path) =>
	Effect.gen(function* () {
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		const fs = yield* FileSystem.FileSystem;
		if (yield* fs.exists(path.join(dir, ".git")).pipe(Effect.orElseSucceed(() => false))) return undefined;
		const found = yield* provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: parent })(
			Effect.gen(function* () {
				const sources = yield* (yield* OkfitConfigFile).discover;
				return sources[0];
			}),
		).pipe(Effect.orElseSucceed(() => undefined));
		return found?.resolver === "project" ? found.path : undefined;
	});

/** A new config now shadows an existing one: say which (stderr, once, after the success lines). */
const reportShadow = (shadowed: { readonly config: string; readonly root: string } | undefined) =>
	shadowed === undefined
		? Effect.void
		: Console.error(`note: the new config in ${shadowed.root} shadows ${shadowed.config} for commands run under it`);

/** The local config override is personal to one checkout: keep it out of git. A skipped step warns and init carries on. */
const reportGitignore = (cwd: string, projectRoot: string) =>
	Effect.gen(function* () {
		const ignored = yield* ensureLocalConfigIgnored(projectRoot);
		if (ignored.outcome === "created" || ignored.outcome === "updated") {
			yield* Console.log(
				`${ignored.outcome === "created" ? "Created" : "Updated"} ${displayRoot(cwd, ignored.path)} to ignore the local config files`,
			);
		} else if (ignored.outcome === "skipped") {
			yield* Console.error(`warning: skipped ${displayRoot(cwd, ignored.path)}: ${ignored.reason}`);
		}
	});

/**
 * `--add-bundle` adds to a knowledge repository only. Before anything is written: the root config must exist, must not
 * describe a bundle of its own (`describesOwnBundle`, the local overlay included), and must hold a `bundle_set.discover`
 * pattern that matches `<name>/okfit.toml` (the resolver's own `GlobPattern` matcher), and `<name>` must be absent or a
 * directory (a link the repository holds is followed, like `--bundle`). Each refusal is exit 64.
 */
const requireKnowledgeRepository = (options: {
	readonly input: InitInput;
	readonly name: string;
	readonly winner: { readonly path: string; readonly resolver: string } | undefined;
	readonly cwd: string;
}) =>
	Effect.gen(function* () {
		const { input, name, winner, cwd } = options;
		const refuse = (reason: string) => new InitAddBundleError({ name, reason });
		// A personal (XDG or system) config is not the repository's root config.
		if (winner === undefined || (Option.isNone(input.config) && winner.resolver !== "project")) {
			return yield* refuse("no root config was found; run `okfit init --knowledge-repo` first");
		}
		const resolved = yield* resolveProjectConfig({ pathArg: input.root, explicitConfigPath: input.config, cwd });
		const declared = Option.match(resolved.localConfig, {
			onNone: () => resolved.fileConfig,
			onSome: (local) => OkfitConfig.merge(resolved.fileConfig, local),
		});
		if (describesOwnBundle(resolved)) {
			return yield* refuse(
				declared.bundle !== undefined
					? `${winner.path} has a [bundle] table, so it describes a bundle of its own and is not a knowledge repository`
					: `${winner.path} declares no [bundle_set] discover, so okfit reads it as an ordinary project whose bundle defaults to okf; add [bundle_set] discover, or run \`okfit init --knowledge-repo\` in an empty repository`,
			);
		}
		const patterns = declared.bundle_set?.discover ?? [];
		const target = `${name}/okfit.toml`;
		if (!patterns.some((pattern) => patternMatches(pattern, target))) {
			return yield* refuse(
				patterns.length === 0
					? `${winner.path} has no bundle_set.discover pattern, so it would not discover ${target}`
					: `no bundle_set.discover pattern in ${winner.path} (${patterns.map((pattern) => JSON.stringify(pattern)).join(", ")}) matches ${target}${nestedLayoutHint(patterns, name)}`,
			);
		}
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		// The repository root is what the winning config anchors (its directory, or the parent of `.config/`), which
		// `resolveProjectConfig` already computed: never the working directory.
		const root = resolved.projectRoot;
		const entry = path.join(root, name);
		const lstat = yield* Effect.option(fs.lstat(entry));
		if (Option.isSome(lstat)) {
			const stat = yield* Effect.option(fs.stat(entry));
			if (Option.isNone(stat) || stat.value.type !== "Directory") {
				return yield* refuse(`${entry} exists and is not a directory`);
			}
		}
		return root;
	});

/** Whether `pattern` compiles and matches `target`; a pattern that does not compile matches nothing. */
const patternMatches = (pattern: string, target: string): boolean => {
	const compiled = GlobPattern.compileResult(pattern);
	return Result.isSuccess(compiled) && compiled.success.matches(target);
};

/** Characters that make a string a glob rather than a path: wildcards, classes, braces and extglob groups. */
const GLOB_METACHARACTER = /[*?[\]{}()!]/;

/**
 * The sentence added to a refusal when every discovery pattern is deeper than `<dir>/okfit.toml`: a nested layout,
 * which `--add-bundle` never writes. Names the concrete path when replacing each `*` segment with the name gives one
 * a pattern matches. Only a pattern whose other segments are plain (no glob metacharacter) yields an example, tested
 * on the pattern, so a name that itself holds `!` or `(` still gets one.
 */
const nestedLayoutHint = (patterns: ReadonlyArray<string>, name: string): string => {
	if (!patterns.every((pattern) => pattern.split("/").length > 2)) return "";
	const concrete = patterns
		.filter((pattern) => pattern.split("/").every((segment) => segment === "*" || !GLOB_METACHARACTER.test(segment)))
		.map((pattern) =>
			pattern
				.split("/")
				.map((segment) => (segment === "*" ? name : segment))
				.join("/"),
		)
		.find((candidate) => patterns.some((pattern) => patternMatches(pattern, candidate)));
	return `. --add-bundle adds a bundle as a direct child of the repository root; for this layout create the directory by hand${concrete === undefined ? "" : ` (for example ${concrete})`}`;
};

/** `--add-bundle`'s value: one top-level directory name, validated like `--bundle`, never starting with a dot. */
const bundleDirOf = (value: string): Effect.Effect<string, InitBundleDirError> => {
	const checked = checkBundleDir(value);
	if (!checked.ok) return Effect.fail(new InitBundleDirError({ value, reason: checked.reason }));
	if (checked.dir.includes("/")) {
		return Effect.fail(new InitBundleDirError({ value, reason: "must be one top-level directory name" }));
	}
	if (checked.dir.startsWith(".")) {
		return Effect.fail(
			new InitBundleDirError({ value, reason: "must not start with a dot (a hidden directory is never discovered)" }),
		);
	}
	return Effect.succeed(checked.dir);
};

/** `okfit init`'s parsed flags and argument. @internal */
export interface InitInput {
	readonly root: Option.Option<string>;
	readonly config: Option.Option<string>;
	readonly profile: Option.Option<string>;
	readonly bundle: Option.Option<string>;
	readonly configLocation: Option.Option<InitConfigLocation>;
	readonly knowledgeRepo: boolean;
	readonly addBundle: Option.Option<string>;
}

/** @public */
export const initCommand = Command.make(
	"init",
	{
		root: rootFlag,
		config: configFlag,
		profile: profileFlag,
		bundle: bundleFlag,
		configLocation: configLocationFlag,
		knowledgeRepo: knowledgeRepoFlag,
		addBundle: addBundleFlag,
	},
	(input) => initProgram(input, process.cwd()),
).pipe(
	Command.withDescription(
		"Scaffold a new OKF bundle: a config file, the bundle's root and per-directory index files, a project stub, and an initial log entry. --knowledge-repo scaffolds a knowledge repository's root config instead (no bundle); --add-bundle <name> adds a bundle to one.",
	),
);
