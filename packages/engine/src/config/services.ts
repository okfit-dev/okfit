import { Git } from "@effected/git";
import type { AppDirs, Xdg, XdgEnvError } from "@effected/xdg";
import type { FileSystem, Path } from "effect";
import { Layer } from "effect";
import type { Digest } from "effect/crypto";
import type { ProfileCodeTrust } from "../grants/trustLayer.js";
import { OkfitPlatform } from "../platform.js";
import { PluginResolver } from "../plugins/resolver.js";
import type { BuiltinProfile } from "../profiles/resolver.js";
import { ProfileResolver } from "../profiles/resolver.js";

/**
 * The services that resolving a project's config and its bundle set needs (`resolveProjectConfig`, `resolveBundleSet`),
 * besides the config file service `provideConfig` gives. {@link configServicesLayer} provides them all.
 *
 * @public
 */
export type ConfigServices =
	FileSystem.FileSystem | Path.Path | Digest.Digest | AppDirs | Xdg | Git | ProfileResolver | PluginResolver;

/**
 * What {@link configServicesLayer} is built from.
 *
 * @public
 */
export interface ConfigServicesOptions {
	/** The profiles the distribution ships (`BUILTIN_PROFILES` of `@okfit/profiles/builtin`). */
	readonly builtins: ReadonlyArray<BuiltinProfile>;
	/** The profile-code gate (`profileCodeTrust`). Omitted, no user is known and nothing is granted, so all profile code is held. */
	readonly trust?: ProfileCodeTrust | undefined;
}

/**
 * Every service config resolution needs, on the live platform, under one profile-code gate: what each okfit front end
 * runs on and the one layer a library consumer provides. Bind the result once, because a layer memoizes by reference.
 * It fails with `XdgEnvError` when `HOME` is unset, as `OkfitPlatform` does.
 *
 * @public
 */
export const configServicesLayer = (
	options: ConfigServicesOptions,
): Layer.Layer<Layer.Success<typeof OkfitPlatform> | Git | ProfileResolver | PluginResolver, XdgEnvError> =>
	Layer.mergeAll(
		Git.layer,
		ProfileResolver.layer({ builtins: options.builtins }),
		PluginResolver.layer,
		options.trust?.layer ?? Layer.empty,
	).pipe(Layer.provideMerge(OkfitPlatform));
