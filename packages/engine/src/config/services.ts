import { Git } from "@effected/git";
import type { AppDirs, Xdg, XdgEnvError } from "@effected/xdg";
import type { PluginDefinition } from "@okfit/core";
import type { FileSystem, Path } from "effect";
import { Effect, Layer } from "effect";
import type { Digest } from "effect/crypto";
import { OkfitPlatform } from "../platform.js";
import { pluginCacheRoot } from "../plugins/pluginCache.js";
import { PluginResolver } from "../plugins/resolver.js";

/**
 * The services that resolving a project's config and its bundle set needs (`resolveProjectConfig`, `resolveBundleSet`),
 * besides the config file service `provideConfig` gives. {@link configServicesLayer} provides them all.
 *
 * @public
 */
export type ConfigServices = FileSystem.FileSystem | Path.Path | Digest.Digest | AppDirs | Xdg | Git | PluginResolver;

/**
 * What {@link configServicesLayer} is built from.
 *
 * @public
 */
export interface ConfigServicesOptions {
	/** The plugins the distribution ships (`BUILTIN_PLUGINS` of `@okfit/profiles/builtin`). */
	readonly builtins: ReadonlyArray<PluginDefinition>;
	/** Called before the code of a plugin the config declares may run, each time (`PluginResolver.layer`). */
	readonly onPluginCode?: (() => void) | undefined;
}

/**
 * Every service config resolution needs, on the live platform: what each okfit front end
 * runs on and the one layer a library consumer provides. Bind the result once, because a layer memoizes by reference.
 * It fails with `XdgEnvError` when `HOME` is unset, as `OkfitPlatform` does.
 *
 * @public
 */
export const configServicesLayer = (
	options: ConfigServicesOptions,
): Layer.Layer<Layer.Success<typeof OkfitPlatform> | Git | PluginResolver, XdgEnvError> =>
	Layer.mergeAll(
		Git.layer,
		Layer.unwrap(Effect.map(pluginCacheRoot, (cache) => PluginResolver.layer({ ...options, cache }))),
	).pipe(Layer.provideMerge(OkfitPlatform));
