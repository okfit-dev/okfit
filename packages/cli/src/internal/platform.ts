import { OkfitPlatform, ProfileResolver } from "@okfit/engine";
import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";
import { Layer } from "effect";

/**
 * What every command runs on: the engine's platform and the resolver of the profiles this distribution ships. Bound once
 * here, because a layer memoizes by reference. `main.ts` provides it at the edge, inside failure reporting.
 *
 * @internal
 */
export const cliPlatform = Layer.merge(OkfitPlatform, ProfileResolver.layer({ builtins: BUILTIN_PROFILES }));
