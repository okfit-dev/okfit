import type { PluginDefinition } from "@okfit/core";
import { okfitPlugin } from "./okfit/plugin.js";

export { okfitPlugin } from "./okfit/plugin.js";

/**
 * The plugins the okfit distribution ships, today {@link okfitPlugin} alone. A front end passes this list to the engine's
 * `configServicesLayer({ builtins })` or `PluginResolver.layer({ builtins })`; the engine names no plugin and no profile, and
 * does not import this subpath.
 *
 * @public
 */
export const BUILTIN_PLUGINS: ReadonlyArray<PluginDefinition> = [okfitPlugin];
