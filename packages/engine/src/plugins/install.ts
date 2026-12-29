import type { AppDirs } from "@effected/xdg";
import type { FileSystem, Path } from "effect";
import { Effect, Option, Runtime, Schema } from "effect";
import type { Digest } from "effect/crypto";
import type { ChildProcessSpawner } from "effect/process";
import type { ResolvedProjectConfig } from "../config/resolve.js";
import type { BundleSet } from "../config/set.js";
import { untrustedLine } from "../render/plainLine.js";
import type { Composition, DeclaredPlugin } from "./compose.js";
import { BY_MANAGER } from "./packages.js";
import type { CacheTarget } from "./pluginCache.js";
import { cachedPackageDir, findCached, pluginCacheRoot } from "./pluginCache.js";

/**
 * What {@link installPlugins} did about one package a config declares as a plugin:
 *
 * - `installed`: it was downloaded into okfit's cache;
 * - `present`: the cache holds a complete copy already, from the registry that would be asked, so nothing was asked of it;
 * - `node_modules`: the project has it installed, and that copy is the one used;
 * - `skipped`: its config's plugins may not run here, so nothing is downloaded for it;
 * - `failed`: there is no copy, or no new one under `force` or from the registry npm's settings give now, and `reason` says
 *   why. An older copy stays, and is used.
 *
 * @public
 */
export type PluginInstallState = "installed" | "present" | "node_modules" | "skipped" | "failed";

/**
 * One package a config declares as a plugin, and what {@link installPlugins} did about it.
 *
 * @public
 */
export interface PluginInstallRow {
	/** The plugin's name in the config, `recipes` for `[plugins.recipes]`. */
	readonly name: string;
	readonly package: string;
	/** The version in use from `node_modules`, else the one the config declares; absent when neither gives one. */
	readonly version?: string;
	/** The bundle whose config declares it; absent for a project's config that describes no bundle of its own. */
	readonly bundle?: string;
	readonly state: PluginInstallState;
	/** Why it was `skipped` or `failed`, as one cleaned line with no path of this machine and no credential. */
	readonly reason?: string;
}

/**
 * What {@link installPlugins} works on.
 *
 * @public
 */
export interface InstallPluginsOptions {
	readonly set: BundleSet;
	readonly resolved: ResolvedProjectConfig;
	/** The plugins to act on, by their names in the config; every one when absent or empty. */
	readonly names?: ReadonlyArray<string> | undefined;
	/** Download a package again that the cache already holds. */
	readonly force?: boolean | undefined;
	/** The process's environment: npm's settings (`npm_config_*`), the user's home and the proxies are read from it. */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** npm's own global prefix, whose `etc/npmrc` is read when no setting names another. Without it that file is not read. */
	readonly globalPrefix?: string | undefined;
}

/**
 * A plugin was named that no config of the bundle set declares.
 *
 * @public
 */
export class UnknownPluginError extends Schema.TaggedError<UnknownPluginError>()("UnknownPluginError", {
	names: Schema.Array(Schema.String),
	declared: Schema.Array(Schema.String),
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		const known = this.declared.length === 0 ? "none is declared" : `declared: ${this.declared.join(", ")}`;
		return untrustedLine(`no config declares the plugin ${this.names.join(", ")} (${known})`);
	}
}

/** Downloads at once: enough to be quick, few enough for a registry that counts requests. */
const DOWNLOADS_AT_ONCE = 4;

/** What a row needs before it can be settled: nothing, or the package that must be in the cache. */
type Planned =
	| { readonly row: PluginInstallRow; readonly wanted?: undefined }
	| { readonly row: Omit<PluginInstallRow, "state">; readonly wanted: CacheTarget };

/** One declared plugin, and the bundle its config is of. */
interface Declared {
	readonly plugin: DeclaredPlugin;
	readonly bundle: string | undefined;
}

/** The plugins the project's config declares, then those of every other bundle's, each with the bundle. */
const declaredIn = (set: BundleSet, resolved: ResolvedProjectConfig): ReadonlyArray<Declared> => {
	const own = Option.getOrUndefined(set.own);
	const configs: Array<readonly [string | undefined, Composition]> = [[own?.name, resolved.composition]];
	for (const { name, composition } of set.bundles) {
		if (composition !== undefined && composition !== resolved.composition) configs.push([name, composition]);
	}
	return configs.flatMap(([bundle, { plugins }]) => plugins.map((plugin) => ({ plugin, bundle })));
};

/** What there is to do for one declared package, from what the resolution found and what the cache holds. */
const planned = ({ plugin, bundle }: Declared, cache: string, force: boolean) =>
	Effect.gen(function* () {
		const { package: name = "", version, registry } = plugin.declaration;
		const inUse = plugin.place === "node_modules" ? (plugin.version ?? version) : version;
		const row = {
			name: plugin.name,
			package: name,
			...(inUse === undefined ? {} : { version: inUse }),
			...(bundle === undefined ? {} : { bundle }),
		};
		const settled = (state: PluginInstallState, reason?: string): Planned => ({
			row: { ...row, state, ...(reason === undefined ? {} : { reason: untrustedLine(reason) }) },
		});
		if (plugin.refusal?.code === "plugin-not-loaded") return settled("skipped", plugin.refusal.reason);
		if (plugin.place === "node_modules") return settled("node_modules");
		if (version === undefined) {
			return settled(
				"failed",
				`the config gives no \`version\`, and okfit chooses none: add the exact version, or ${BY_MANAGER}`,
			);
		}
		const wanted = { package: name, version, registry };
		const cached = force ? undefined : yield* findCached(cache, wanted);
		if (cached !== undefined && registry !== undefined) return settled("present");
		// With no registry in the config, npm's settings give it, and they may give another one than when the copy was made.
		return {
			row,
			wanted: { ...wanted, dir: yield* cachedPackageDir(cache, wanted), kept: cached?.registry },
		} satisfies Planned;
	});

/**
 * Puts the packages the bundle set's configs declare as plugins into okfit's own cache, and says of each what became of it. It
 * is the only part of okfit that downloads a plugin.
 *
 * @remarks
 * One plugin's failure is its row's and stops no other. The effect fails only for a name no config declares.
 *
 * Give it what a resolution under `withoutPluginCode` made: any other has run the code of every plugin that is there already,
 * and a copy whose code ends the process could then never be replaced. Only plugins that may run are downloaded, as that
 * resolution found: those it kept out are `skipped`. A plugin that is a file (`path`) needs no download and has no row.
 *
 * Which registry is asked, and with which credential, is for npm's settings: the user's and the global npmrc and
 * `npm_config_*`. The project's `.npmrc` is never read, because a cloned file could send the user's token to another host.
 * Nothing of a package is run: neither its install scripts nor the plugin.
 *
 * A second install of one package waits for the first. Provide `CheckoutLockProcess` so that the lock of one whose process is
 * gone is taken at once; without it the next install waits until the lock is 30 seconds old.
 *
 * @public
 */
export const installPlugins = Effect.fn("Plugins.install")(function* ({
	set,
	resolved,
	names = [],
	force = false,
	env,
	globalPrefix,
}: InstallPluginsOptions): Effect.fn.Return<
	ReadonlyArray<PluginInstallRow>,
	UnknownPluginError,
	AppDirs | ChildProcessSpawner.ChildProcessSpawner | Digest.Digest | FileSystem.FileSystem | Path.Path
> {
	const declared = declaredIn(set, resolved);
	const known = new Set(declared.map(({ plugin }) => plugin.name));
	const unknown = names.filter((name) => !known.has(name));
	if (unknown.length > 0) return yield* new UnknownPluginError({ names: unknown, declared: [...known] });

	const cache = yield* pluginCacheRoot;
	const plan = yield* Effect.forEach(
		declared.filter(({ plugin }) => plugin.origin === "package" && (names.length === 0 || names.includes(plugin.name))),
		(entry) => planned(entry, cache, force),
	);
	// Two configs that declare one package share its directory, so it is downloaded once.
	const wanted = new Map(
		plan.flatMap((entry) => (entry.wanted === undefined ? [] : [[entry.wanted.dir, entry.wanted]])),
	);
	const outcomes = new Map<string, Pick<PluginInstallRow, "state" | "reason">>();
	if (wanted.size > 0) {
		// Loaded here so that no command but this one loads npm's settings, its registry client and its HTTP client.
		const { downloader } = yield* Effect.promise(() => import("./download.js"));
		yield* downloader({ cache, env, force, globalPrefix }).pipe(
			Effect.flatMap((download) =>
				Effect.forEach(
					wanted.values(),
					(target) => Effect.map(download(target), (outcome) => outcomes.set(target.dir, outcome)),
					{ concurrency: DOWNLOADS_AT_ONCE, discard: true },
				),
			),
			Effect.scoped,
		);
	}
	return plan.map(
		(entry): PluginInstallRow =>
			entry.wanted === undefined
				? entry.row
				: { ...entry.row, ...(outcomes.get(entry.wanted.dir) ?? { state: "failed" }) },
	);
});
