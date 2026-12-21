import { Git } from "@effected/git";
import { OkfitPlatform, ProfileResolver, profileGrantsLayer } from "@okfit/engine";
import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";
import { Layer } from "effect";

/**
 * What every command runs on: the engine's platform, the resolver of the profiles this distribution ships, and `Git`, which
 * config resolution asks whether a local config file is tracked (a tracked one grants no profile code), and the user's profile-code
 * grants read from the data directory (what lets a repository's profile code run). Bound once here,
 * because a layer memoizes by reference. `main.ts` provides it at the edge, inside failure reporting.
 *
 * @internal
 */
export const cliPlatform = Git.layer.pipe(
	Layer.provideMerge(
		profileGrantsLayer.pipe(
			Layer.provideMerge(Layer.merge(OkfitPlatform, ProfileResolver.layer({ builtins: BUILTIN_PROFILES }))),
		),
	),
);
