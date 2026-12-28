import { configServicesLayer } from "@okfit/engine";
import { BUILTIN_PLUGINS } from "@okfit/profiles/builtin";

/** The services `main.ts` runs every command on, with no profile-code gate: no profile code runs in a test that uses it. */
export const cliPlatform = configServicesLayer({ builtins: BUILTIN_PLUGINS });
