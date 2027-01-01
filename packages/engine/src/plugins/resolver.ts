import type { PluginDeclaration, PluginDefinition } from "@okfit/core";
import type { FileSystem } from "effect";
import { Context, Effect, Layer, Option, Path, Result } from "effect";
import type { Digest } from "effect/crypto";
import { problemsLine, untrustedLine } from "../render/plainLine.js";
import type { LoadedPlugin } from "./load.js";
import { loadPlugin } from "./load.js";
import { makeLoadCache } from "./loadCache.js";
import {
	CHANGED_WHILE_LOADING,
	LoadStop,
	MAX_MODULE_BYTES,
	cleaned,
	confined,
	digestOf,
	importChecked,
	readText,
	resolveModule,
	textOf,
	withoutPaths,
} from "./moduleFile.js";
import type { ReadPackage } from "./packages.js";
import { BY_MANAGER, findPackage, packageEntry, readPackage } from "./packages.js";
import { cachedPackageDir, findCached, overSwaps } from "./pluginCache.js";
import type { RuleModule, RuleModuleRequest } from "./ruleModule.js";
import { makeRuleModules } from "./ruleModule.js";

/** How many plugins one resolver keeps loaded, and how many last good ones. */
const CAPACITY = 64;

const WORDS = { what: "the module", many: "plugins" };

/**
 * Where the plugins of one config are resolved from, and whether they may run.
 *
 * @public
 */
export interface PluginScope {
	/** The directory a `path` is relative to, and where the search for a `package` starts. */
	readonly projectRoot: string;
	/** The repository that holds the config: no plugin's module lies outside it, through a link or not. */
	readonly confineRoot: string;
	/** Whether plugins may run. When false, nothing is read and nothing is imported. */
	readonly run: boolean;
	/** Why they may not, and what to do about it, as one clause of the finding. */
	readonly because?: string;
}

/**
 * Why a plugin did not load: the finding it becomes, and one cleaned line that names the plugin and no absolute path.
 *
 * @public
 */
export interface PluginRefusal {
	readonly code: "plugin-unloadable" | "plugin-contract-unsupported" | "plugin-not-loaded";
	/** The reason alone, for a place that names the plugin already. */
	readonly reason: string;
	/** The finding: which plugin, then the reason. */
	readonly message: string;
}

/** The finding of a refusal, from the parts of the plugin's declaration, each one clean line. @internal */
export const refusalMessage = (name: string, origin: "path" | "package", display: string, reason: string): string =>
	`[plugins.${untrustedLine(name)}] ${origin} "${display}": ${reason}`;

/**
 * The place a plugin's package is in: the project's own `node_modules`, or okfit's cache, where `okfit plugins install` puts
 * what it downloads.
 *
 * @public
 */
export type PluginPlace = "node_modules" | "cache";

/**
 * The file a plugin was read from: its module's real path, inside the repository or okfit's own cache of downloaded plugins,
 * and the sha256 of the text that was read.
 *
 * @remarks
 * The digest covers the entry module alone. What that module imports, its own files or its dependencies, Node resolves and
 * keeps for the life of the process: an edit there is seen only when the entry changes too, and not even then for a file
 * this process imported already. A file or a package that was missing is another matter: the import failed, so it is made
 * again at the next resolution.
 *
 * @public
 */
export interface PluginSources {
	readonly module: string;
	readonly digest: string;
	/**
	 * For a package that is in neither place a plugin may come from, the other files whose coming would repair it: `module` is
	 * the `package.json` a package manager would write, and this is the one `okfit plugins install` would.
	 */
	readonly elsewhere?: ReadonlyArray<string>;
}

/**
 * What {@link PluginResolver} answers for one declared plugin.
 *
 * @public
 */
export type PluginOutcome =
	| {
			readonly _tag: "Loaded";
			readonly plugin: LoadedPlugin;
			readonly sources: PluginSources;
			/** Where the package is; absent for a plugin that is a file. */
			readonly place?: PluginPlace;
			/** Set when the module now says something that does not load: `plugin` is then the last that did, and this is why. */
			readonly retained?: PluginRefusal;
	  }
	| {
			readonly _tag: "Refused";
			readonly refusal: PluginRefusal;
			/**
			 * The file a repair would show in, for a front end to watch: the module, when the refusal came from what it says or
			 * from its not being there; or the package.json that is missing or gives another version. A file that is not there
			 * has the digest of no text. Absent for a path that leaves the repository, which is neither read nor watched.
			 */
			readonly sources?: PluginSources;
			/** Where the package is, when a copy of the right version was found and its plugin did not load. */
			readonly place?: PluginPlace;
	  }
	| {
			/** It was found and may run, and the resolution runs no plugin's code ({@link withoutPluginCode}). */
			readonly _tag: "Located";
			readonly place?: PluginPlace;
			/** The version its package gives; absent for a plugin that is a file. */
			readonly version?: string;
	  };

/**
 * What the resolver answers.
 *
 * @public
 */
export interface PluginResolverShape {
	/**
	 * The plugins okfit ships, loaded once for the life of the layer, in the order the front end listed them. One that does not
	 * load, or two of one name, is a defect of the front end, never an input error.
	 */
	readonly builtins: Effect.Effect<ReadonlyArray<LoadedPlugin>>;
	/**
	 * The plugin `declaration` names, declared as `[plugins.<name>]`: loaded, or the refusal to report. Total: nothing it
	 * reads, imports or runs fails the program. A module that blocks the thread cannot be stopped.
	 *
	 * Bundles that declare one plugin in the same words share one frozen value, loaded again when its module's text or its
	 * package's version changes. A module edited into one that does not load leaves the last good plugin in force. That is
	 * for its text alone: a module that is gone, or a package of another version than the declared one, is a refusal.
	 *
	 * A package is looked for in `node_modules`, then in okfit's cache. It is never downloaded here. A copy in the cache that
	 * another okfit is replacing just then is looked for again, for a tenth of a second at most.
	 *
	 * A definition that was judged and refused is not judged again until the module's text changes. An import that failed or
	 * ran out of time is tried again at every resolution, within the same budget and without running code a second time.
	 */
	readonly resolve: (
		name: string,
		declaration: PluginDeclaration,
		scope: PluginScope,
	) => Effect.Effect<PluginOutcome, never, FileSystem.FileSystem | Path.Path | Digest.Digest>;
	/** A module of the project's own markdown rules (`[markdown.custom_rules.<id>]`). Total, as `resolve` is. @internal */
	readonly resolveRules: (
		request: RuleModuleRequest,
	) => Effect.Effect<RuleModule, never, FileSystem.FileSystem | Path.Path | Digest.Digest>;
	/** How many loads and how many last good plugins it holds. Both are bounded. @internal */
	readonly held: () => { readonly loads: number; readonly lastGood: number };
}

/** Whether a resolution stops where a plugin's code would run ({@link withoutPluginCode}). @internal */
export const LocateOnly = Context.Reference<boolean>("okfit/LocatePluginsOnly", { defaultValue: () => false });

/**
 * Has `resolution` (a `resolveProjectConfig`, a `resolveBundleSet`) find where each declared plugin is, in which version, and
 * whether it may run, and import nothing: no plugin and no module of markdown rules. What it answers is for
 * `installPlugins` alone. It holds nothing the plugins define, so no finding about the config can be told from it.
 *
 * @public
 */
export const withoutPluginCode: <A, E, R>(resolution: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> =
	Effect.provideService(LocateOnly, true);

/** A plugin's module where it is: its real path, what it may not leave, and the version of the package that holds it. */
interface Located {
	readonly real: string;
	readonly base: string;
	readonly version?: string | undefined;
}

/** The copy of a package that is used, and which kind of place it is in. */
interface PackageCopy extends ReadPackage {
	readonly place: PluginPlace;
}

/** What gets a plugin that is not in `node_modules`. */
const INSTALL = "`okfit plugins install`";

/** The copy of the package in `node_modules`, when it is of the version the config declares or the config declares none. */
const installedCopy = (name: string, declared: string | undefined, scope: PluginScope) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const base = yield* findPackage(name, scope);
		if (base === undefined) {
			// Where a package manager run in the project would put it, when that is a place in the repository.
			const wanted = path.join(scope.projectRoot, "node_modules", name, "package.json");
			const place = yield* Effect.option(confined(scope.confineRoot, wanted, "the package"));
			return { absent: Option.getOrUndefined(place) } as const;
		}
		const found = yield* readPackage(base, name);
		if (declared !== undefined && found.version !== declared) {
			const installed = found.version === undefined ? "gives no version" : `is version ${found.version}`;
			return yield* new LoadStop({
				message: `the config declares version ${declared} but the installed package ${installed}: install the declared one, or change \`version\``,
				missing: found.file,
			});
		}
		return { ...found, place: "node_modules" } satisfies PackageCopy;
	});

/**
 * The copy of the package a config declares: the one in `node_modules`, else the one in okfit's own cache, which holds
 * exact versions alone. Nothing is downloaded: with neither, the refusal says what to run and names both places.
 */
const packageCopy = (
	{ package: name = "", version, registry }: PluginDeclaration,
	scope: PluginScope,
	cache: string | undefined,
) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const found = yield* Effect.result(installedCopy(name, version, scope));
		if (Result.isSuccess(found) && "place" in found.success) return found.success;
		const missing = Result.isSuccess(found) ? found.success.absent : found.failure.missing;
		const refused = (message: string, places: ReadonlyArray<string | undefined>) => {
			const [first, ...rest] = places.flatMap((place) => (place === undefined ? [] : [place]));
			return new LoadStop({
				message,
				...(first === undefined ? {} : { missing: first }),
				...(rest.length === 0 ? {} : { elsewhere: rest }),
			});
		};
		if (cache === undefined || version === undefined) {
			if (Result.isFailure(found)) return yield* found.failure;
			const byVersion = cache === undefined ? "" : ", or add its `version` to the config so that okfit can download it";
			return yield* refused(`the package is not installed: ${BY_MANAGER}${byVersion}`, [missing]);
		}
		const declaration = { package: name, version, registry };
		const cached = yield* findCached(cache, declaration);
		if (cached !== undefined) {
			return { ...(yield* readPackage(cached.base, name)), place: "cache" } satisfies PackageCopy;
		}
		const place = yield* Effect.option(
			confined(cache, path.join(yield* cachedPackageDir(cache, declaration), "package.json"), "the package"),
		);
		return yield* refused(
			Result.isFailure(found)
				? `${found.failure.message}. ${INSTALL} downloads a copy for okfit alone`
				: `the package is not installed: run ${INSTALL}, or ${BY_MANAGER}`,
			[missing, Option.getOrUndefined(place)],
		);
	});

/** The module of a package's copy, by the entry Node would import. */
const locateEntry = (copy: PackageCopy) =>
	Effect.map(
		packageEntry(copy, copy.place === "cache"),
		(real): Located => ({ real, base: copy.base, version: copy.version }),
	);

const locatePath = (file: string, { projectRoot, confineRoot }: PluginScope) =>
	Effect.map(
		resolveModule(file, projectRoot, confineRoot, {
			what: WORDS.what,
			relative: "the path must be relative to the project root",
		}),
		(real): Located => ({ real, base: confineRoot }),
	);

/** The default export of a module, whose binding may throw when it is read. */
const defaultOf = (module: object): Result.Result<unknown, string> => {
	try {
		const { default: exported } = module as { readonly default?: unknown };
		return exported === undefined ? Result.fail("the module has no default export") : Result.succeed(exported);
	} catch (thrown) {
		return Result.fail(`importing the module threw: ${textOf(thrown)}`);
	}
};

/** The built-in plugins loaded as any plugin is, no plugin and no profile of them named twice. */
const loadBuiltins = (definitions: ReadonlyArray<PluginDefinition>): Effect.Effect<ReadonlyArray<LoadedPlugin>> =>
	Effect.gen(function* () {
		const loaded = yield* Effect.forEach(definitions, (definition) =>
			Effect.orDie(loadPlugin({ origin: "builtin", definition })),
		);
		for (const [what, names] of [
			["plugins", loaded.map(({ name }) => name)],
			["profiles", loaded.flatMap(({ definition }) => Object.keys(definition.profiles ?? {}))],
		] as const) {
			const twice = names.find((name, at) => names.indexOf(name) !== at);
			if (twice !== undefined) return yield* Effect.die(new Error(`two built-in ${what} are named "${twice}"`));
		}
		return loaded;
	});

type Loading =
	| { readonly plugin: LoadedPlugin }
	/** `retry`: the import failed, for a reason that may lie outside the module's own text, so the next request tries it again. */
	| { readonly refusal: PluginRefusal; readonly retry?: true };

/**
 * Holds the plugins okfit ships, and finds, imports and loads those a config declares and the project's own markdown rules.
 * To declare one is to trust it: whether plugins may run at all is the only gate, and it holds no built-in one.
 *
 * @public
 */
export class PluginResolver extends Context.Service<PluginResolver, PluginResolverShape>()(
	"@okfit/engine/PluginResolver",
) {
	/**
	 * The live resolver, over the plugins the distribution ships: the engine names none of its own. What it keeps lasts as long
	 * as the layer, so bind the result once: a layer memoizes by reference.
	 */
	static readonly layer = (options: {
		readonly builtins: ReadonlyArray<PluginDefinition>;
		/** Called before a module of a plugin or of markdown rules is imported, each time: from then on its code may run. */
		readonly onPluginCode?: (() => void) | undefined;
		/** The directory of downloaded plugins, looked in after `node_modules`. Without it only `node_modules` is. */
		readonly cache?: string | undefined;
	}): Layer.Layer<PluginResolver> =>
		Layer.effect(
			PluginResolver,
			Effect.gen(function* () {
				const builtins = yield* Effect.cached(loadBuiltins(options.builtins));
				const loads = yield* makeLoadCache<Loading>(CAPACITY, (loading) => !("retry" in loading));
				// Least recently used first.
				const lastGood = new Map<string, LoadedPlugin>();
				const remember = (key: string, plugin: LoadedPlugin) => {
					lastGood.delete(key);
					lastGood.set(key, plugin);
					for (const old of lastGood.keys()) {
						if (lastGood.size <= CAPACITY) break;
						lastGood.delete(old);
					}
				};
				const resolveOnce: PluginResolverShape["resolve"] = (name, declaration, scope) =>
					Effect.gen(function* () {
						const { path: file, package: packageName = "", version: declared } = declaration;
						const origin = file === undefined ? "package" : "path";
						const display = cleaned(scope, [], file ?? packageName);
						const refusal = (
							code: PluginRefusal["code"],
							detail: string,
							known: ReadonlyArray<string> = [],
						): PluginRefusal => {
							const reason = cleaned(scope, known, detail);
							return { code, reason, message: refusalMessage(name, origin, display, reason) };
						};
						if (!scope.run) {
							const reason = cleaned(scope, [], scope.because ?? "plugins may not run here");
							const message = refusalMessage(name, origin, display, `it was not loaded, because ${reason}`);
							return { _tag: "Refused", refusal: { code: "plugin-not-loaded", reason, message } } as const;
						}
						const found = yield* Effect.result<
							Located | PackageCopy,
							LoadStop,
							FileSystem.FileSystem | Path.Path | Digest.Digest
						>(file === undefined ? packageCopy(declaration, scope, options.cache) : locatePath(file, scope));
						const place = Result.isSuccess(found) && "place" in found.success ? { place: found.success.place } : {};
						if (Result.isSuccess(found) && (yield* LocateOnly)) {
							const { version } = found.success;
							return {
								_tag: "Located",
								...place,
								...(version === undefined ? {} : { version: untrustedLine(version) }),
							} as const;
						}
						const located = yield* Effect.result(
							Effect.flatMap(Effect.fromResult(found), (at) => ("place" in at ? locateEntry(at) : Effect.succeed(at))),
						);
						/** A refusal for where the files are, with the files whose coming would repair it. */
						const misplaced = ({ message, missing, elsewhere }: LoadStop, known: ReadonlyArray<string> = []) =>
							Effect.gen(function* () {
								const refused = {
									_tag: "Refused",
									refusal: refusal("plugin-unloadable", message, known),
									...place,
								} as const;
								if (missing === undefined) return refused;
								const digest = yield* digestOf("");
								const others = elsewhere === undefined ? {} : { elsewhere };
								return { ...refused, sources: { module: missing, digest, ...others } };
							});
						if (Result.isFailure(located)) return yield* misplaced(located.failure);
						const { real, base, version }: Located = located.success;
						const known = file === undefined ? [real, base] : [real];
						// All that a load depends on beside the module's text and its version.
						const variant = JSON.stringify([name, origin, display]);
						const key = `${variant}\0${real}`;
						const retain = (refused: PluginRefusal, sources: PluginSources): PluginOutcome => {
							const good = lastGood.get(key);
							if (good === undefined || (declared !== undefined && good.version !== declared)) {
								return { _tag: "Refused", refusal: refused, sources, ...place };
							}
							remember(key, good);
							return { _tag: "Loaded", plugin: good, sources, ...place, retained: refused };
						};
						const read = yield* Effect.result(readText(base, real, MAX_MODULE_BYTES, WORDS.what));
						if (Result.isFailure(read)) {
							if (read.failure.soft !== true) return yield* misplaced(read.failure, known);
							const refused = refusal("plugin-unloadable", read.failure.message, known);
							return retain(refused, { module: real, digest: yield* digestOf("") });
						}
						const text = read.success;
						const digest = yield* digestOf(text);
						const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
						const loading = yield* loads.get(
							real,
							`${digest}\0${version ?? ""}`,
							variant,
							Effect.gen(function* () {
								options.onPluginCode?.();
								const answer = yield* importChecked(
									base,
									{ real, text },
									digest,
									WORDS,
									"place" in place && place.place === "cache",
								);
								if ("problem" in answer) {
									return { refusal: refusal("plugin-unloadable", answer.problem, known), retry: true } as const;
								}
								const exported = "module" in answer ? defaultOf(answer.module) : Result.fail(CHANGED_WHILE_LOADING);
								if (Result.isFailure(exported)) {
									return { refusal: refusal("plugin-unloadable", exported.failure, known) };
								}
								const loaded = yield* Effect.result(
									loadPlugin({
										origin,
										definition: exported.success,
										name,
										display,
										version: version === undefined ? undefined : untrustedLine(version),
									}),
								);
								return Result.isSuccess(loaded)
									? { plugin: loaded.success }
									: {
											refusal: refusal(
												loaded.failure.code,
												// Without their paths first: a cut could leave part of one that no longer reads as a path.
												problemsLine(loaded.failure.problems.map((problem) => withoutPaths(scope, known, problem))),
												known,
											),
										};
							}).pipe(
								Effect.catchDefect((defect) =>
									Effect.succeed({
										refusal: refusal("plugin-unloadable", `it could not be loaded: ${textOf(defect)}`, known),
									}),
								),
								Effect.provideContext(services),
							),
						);
						const sources = { module: real, digest };
						if ("refusal" in loading) return retain(loading.refusal, sources);
						remember(key, loading.plugin);
						return { _tag: "Loaded", plugin: loading.plugin, sources, ...place } as const;
					});
				return PluginResolver.of({
					builtins,
					resolveRules: makeRuleModules(options.onPluginCode),
					held: () => ({ loads: loads.held().length, lastGood: lastGood.size }),
					resolve: (name, declaration, scope) =>
						Effect.gen(function* () {
							const once = resolveOnce(name, declaration, scope);
							const { package: packageName, version, registry } = declaration;
							const { cache } = options;
							if (!scope.run || cache === undefined || packageName === undefined || version === undefined) {
								return yield* once;
							}
							const dir = yield* cachedPackageDir(cache, { package: packageName, version, registry });
							return yield* overSwaps(
								dir,
								once,
								(outcome) =>
									(outcome._tag === "Refused" || (outcome._tag === "Loaded" && outcome.retained !== undefined)) &&
									outcome.place !== "node_modules",
							);
						}),
				});
			}),
		);
}
