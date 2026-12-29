import { configServicesLayer } from "@okfit/engine";
import { BUILTIN_PLUGINS } from "@okfit/profiles/builtin";

/** The services `main.ts` runs every command on, without its `onPluginCode`: a plugin that a test's config declares runs. */
export const cliPlatform = configServicesLayer({ builtins: BUILTIN_PLUGINS });
