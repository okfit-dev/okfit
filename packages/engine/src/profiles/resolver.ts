import type { ProfileManifest, ProfileRegister } from "@okfit/core";
import { Cache, Context, Effect, Layer, Option } from "effect";
import type { LoadedProfile } from "./load.js";
import { loadProfile } from "./load.js";

/**
 * One profile the okfit distribution ships, handed to the resolver by the front end: the manifest as a typed literal and
 * the code module's `register`, when it has code. The engine names no profile of its own.
 *
 * @public
 */
export interface BuiltinProfile {
	readonly manifest: ProfileManifest;
	readonly register?: ProfileRegister | undefined;
}

/**
 * What the resolver answers.
 *
 * @public
 */
export interface ProfileResolverShape {
	/**
	 * The loaded profile a config names: `None` for `"none"` and for a name no built-in has (the caller decides what an
	 * unknown name means). One name is loaded once for the life of the layer, so every bundle that names it holds the same
	 * value.
	 *
	 * A built-in that does not load is a defect of the front end that listed it, never an input error.
	 */
	readonly resolve: (name: string) => Effect.Effect<Option.Option<LoadedProfile>>;
	/** The name of every built-in profile, in the order the front end listed them: what a prompt may offer. */
	readonly names: ReadonlyArray<string>;
	/** The id of every check any built-in profile adds: what a front end may name in `disabledChecks` before a bundle has the profile. */
	readonly checkIds: Effect.Effect<ReadonlySet<string>>;
}

/**
 * Resolves a bundle's `[bundle] profile` to a loaded profile. Today the name selects one of the front end's built-in
 * profiles; one loader, {@link loadProfile}, loads each of them.
 *
 * @public
 */
export class ProfileResolver extends Context.Service<ProfileResolver, ProfileResolverShape>()(
	"@okfit/engine/ProfileResolver",
) {
	/**
	 * The resolver over `builtins`. Bind the result to a constant once: a layer memoizes by reference, and a fresh layer
	 * loads every profile again.
	 */
	static readonly layer = (options: {
		readonly builtins: ReadonlyArray<BuiltinProfile>;
	}): Layer.Layer<ProfileResolver> =>
		Layer.effect(
			ProfileResolver,
			Effect.gen(function* () {
				const byName = new Map<string, BuiltinProfile>();
				for (const builtin of options.builtins) {
					const name = builtin.manifest.profile.name;
					if (byName.has(name)) return yield* Effect.die(new Error(`two built-in profiles are named "${name}"`));
					byName.set(name, builtin);
				}
				const loaded = yield* Cache.make({
					capacity: Math.max(1, byName.size),
					lookup: (name: string) => {
						const builtin = byName.get(name);
						return builtin === undefined
							? Effect.die(new Error(`no built-in profile named "${name}"`))
							: Effect.orDie(loadProfile({ origin: "builtin", ...builtin }));
					},
				});
				return ProfileResolver.of({
					names: [...byName.keys()],
					resolve: (name) =>
						byName.has(name) ? Effect.map(Cache.get(loaded, name), Option.some) : Effect.succeed(Option.none()),
					checkIds: Effect.gen(function* () {
						const ids = new Set<string>();
						for (const name of byName.keys()) {
							for (const check of (yield* Cache.get(loaded, name)).checks) ids.add(check.id);
						}
						return ids;
					}),
				});
			}),
		);
}
