import { PackageExports, PackageJsonFormat } from "@effected/package-json";
import type { PluginDeclaration, PluginDefinition } from "@okfit/core";
import type { FileSystem } from "effect";
import { Context, Effect, Layer, Option, Path, Result } from "effect";
import type { Digest } from "effect/crypto";
import { untrustedLine } from "../render/plainLine.js";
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
} from "./moduleFile.js";
import { findPackage } from "./packages.js";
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
 * The file a plugin was read from: its module's real path, inside the repository, and the sha256 of the text that was read.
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

/** A plugin's module where it is: its real path, what it may not leave, and the version of the package that holds it. */
interface Located {
	readonly real: string;
	readonly base: string;
	readonly version?: string;
}

/** The module of the installed package `name`, by the entry Node would import. */
const locatePackage = (name: string, declared: string | undefined, scope: PluginScope) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const base = yield* findPackage(name, scope);
		if (base === undefined) {
			// Where a package manager run in the project would put it, when that is a place in the repository.
			const wanted = path.join(scope.projectRoot, "node_modules", name, "package.json");
			const place = yield* Effect.option(confined(scope.confineRoot, wanted, "the package"));
			return yield* new LoadStop({
				message: "the package is not installed: add it to the project with the project's package manager",
				...(Option.isSome(place) ? { missing: place.value } : {}),
			});
		}
		const what = "its package.json";
		const file = yield* confined(base, path.join(base, "package.json"), what, "the package");
		const parsed = PackageJsonFormat.parseObjectResult(yield* readText(base, file, MAX_MODULE_BYTES, what));
		if (Result.isFailure(parsed)) return yield* new LoadStop({ message: `${what} is not a JSON object` });
		const manifest = parsed.success;
		// A version is a version of the package the config names, so one installed under that name must be it.
		if (typeof manifest.name === "string" && manifest.name !== name) {
			return yield* new LoadStop({ message: `the package installed under that name is "${manifest.name}"` });
		}
		const version = typeof manifest.version === "string" ? manifest.version : undefined;
		if (declared !== undefined && version !== declared) {
			const installed = version === undefined ? "gives no version" : `is version ${version}`;
			return yield* new LoadStop({
				message: `the config declares version ${declared} but the installed package ${installed}: install the declared one, or change \`version\``,
				missing: file,
			});
		}
		// Node's own algorithm, with the conditions of an `import` in Node: `node`, `import` and `default`.
		const entry = PackageExports.resolveResult(manifest, ".");
		if (Result.isFailure(entry)) {
			return yield* new LoadStop({
				message: `the package gives no entry that can be imported: ${entry.failure.message}`,
			});
		}
		const real = yield* resolveModule(entry.success.path, base, base, {
			what: "the package's entry",
			relative: "the package's entry is no file of the package",
			place: "the package",
		});
		return { real, base, ...(version === undefined ? {} : { version }) } satisfies Located;
	});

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
				return PluginResolver.of({
					builtins,
					resolveRules: makeRuleModules(options.onPluginCode),
					held: () => ({ loads: loads.held().length, lastGood: lastGood.size }),
					resolve: (name, declaration, scope) =>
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
							const located = yield* Effect.result(
								file === undefined ? locatePackage(packageName, declared, scope) : locatePath(file, scope),
							);
							/** A refusal for where the files are, with the file whose coming would repair it. */
							const misplaced = ({ message, missing }: LoadStop, known: ReadonlyArray<string> = []) =>
								Effect.gen(function* () {
									const refused = { _tag: "Refused", refusal: refusal("plugin-unloadable", message, known) } as const;
									if (missing === undefined) return refused;
									return { ...refused, sources: { module: missing, digest: yield* digestOf("") } };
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
									return { _tag: "Refused", refusal: refused, sources };
								}
								remember(key, good);
								return { _tag: "Loaded", plugin: good, sources, retained: refused };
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
									const answer = yield* importChecked(base, { real, text }, digest, WORDS);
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
										: { refusal: refusal(loaded.failure.code, loaded.failure.problems.join("; "), known) };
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
							return { _tag: "Loaded", plugin: loading.plugin, sources } as const;
						}),
				});
			}),
		);
}
