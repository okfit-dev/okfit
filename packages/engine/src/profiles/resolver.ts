import { confineReal } from "@effected/walker";
import type { ProfileManifest, ProfileRegister } from "@okfit/core";
import type { FileSystem } from "effect";
import { Cache, Context, Effect, Layer, Option, Path } from "effect";
import type { Digest } from "effect/crypto";
import { withForeignOwnerHint } from "../grants/held.js";
import { judgeCover, pinKeyOf } from "../grants/judge.js";
import { makeLoadCache } from "../plugins/loadCache.js";
import type {
	ExternalOutcome,
	ProfileRefusal,
	ProfileScope,
	ProfileSources,
	ProfileSpec,
	TextsOutcome,
} from "./external.js";
import { foreignOwned, loadTexts, profileNameOf, readProfile, sourcesOf } from "./external.js";
import type { LoadedProfile } from "./load.js";
import { loadProfile } from "./load.js";
import type { RuleModule, RuleModuleRequest } from "./ruleModule.js";
import { makeRuleModules } from "./ruleModule.js";

/** How many external profiles (by real path and revision) one resolver keeps loaded. */
const EXTERNAL_CAPACITY = 64;

/** What the resolver keeps of the last profile that loaded from a manifest, per code state: one value, replaced by the next good load. */
interface LastGood {
	readonly profile: LoadedProfile;
	readonly sources: ProfileSources;
}

/** The number of last-good profiles one resolver keeps: a manifest has at most one per code state. */
const LAST_GOOD_CAPACITY = EXTERNAL_CAPACITY * 3;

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
	/**
	 * The profile a `[bundle.profile]` table names, from a path of the project or a package among its dependencies:
	 * loaded, or the refusal the caller reports as a finding (`profile-unloadable`, `profile-contract-unsupported`) while
	 * the bundle validates against the defaults. Total: nothing it reads, imports or runs fails the program.
	 *
	 * One load is kept per (real path of the manifest, revision, the code state it was loaded under), the revision being the digest of
	 * the manifest text and the entry module's text, so two bundles that name one profile share one frozen value and a
	 * changed file is loaded again (the module under a query that carries the digest). The scope says what the profile may
	 * be given: where it resolves from, the repository it may not leave, and whether its code module may run.
	 *
	 * @internal
	 */
	readonly resolveExternal: (
		spec: ProfileSpec,
		scope: ProfileScope,
	) => Effect.Effect<ExternalOutcome, never, FileSystem.FileSystem | Path.Path | Digest.Digest>;
	/**
	 * A module of the project's own markdown rules (`[markdown.custom_rules.<id>]`), through the gate profile code goes
	 * through. The rules that loaded last are kept here, one set per module, so they outlive a bad edit. Total, as
	 * {@link ProfileResolverShape.resolveExternal} is.
	 *
	 * @internal
	 */
	readonly resolveRules: (
		request: RuleModuleRequest,
	) => Effect.Effect<RuleModule, never, FileSystem.FileSystem | Path.Path | Digest.Digest>;
	/**
	 * What the resolver holds of external profiles: loads kept (one revision per manifest) and last-good profiles kept (one
	 * per manifest and code state). Both are bounded, and a long-lived process that sees any number of edits holds the same.
	 *
	 * @internal
	 */
	readonly held: () => { readonly loads: number; readonly lastGood: number };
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
				const external = yield* makeLoadCache<TextsOutcome>(EXTERNAL_CAPACITY);
				// Least recently set first; a manifest's good load replaces its own entry, so a long-lived process holds one per
				// (manifest, code state) however many times the files change.
				const lastGood = new Map<string, LastGood>();
				const keyOf = (manifest: string, code: ProfileScope["code"]) => `${code}\0${manifest}`;
				const remember = (code: ProfileScope["code"], good: LastGood) => {
					const key = keyOf(good.sources.manifest, code);
					lastGood.delete(key);
					lastGood.set(key, good);
					for (const old of lastGood.keys()) {
						if (lastGood.size <= LAST_GOOD_CAPACITY) break;
						lastGood.delete(old);
					}
				};
				/**
				 * The outcome for a refusal that came from what the files say. The last profile that loaded from this manifest under
				 * this code state stays in force when it is still where it was: the manifest resolved to the same real path (the
				 * caller's key) and the module's real path, resolved again now, is the one it was imported from and still inside the
				 * manifest's directory. A module that moved, or leaves, is a refusal with no profile: its code does not keep running.
				 * Code is never carried across a code state, because the state is part of the key.
				 */
				const retain = (
					scope: ProfileScope,
					refusal: ProfileRefusal,
					sources: ProfileSources,
				): Effect.Effect<ExternalOutcome, never, FileSystem.FileSystem | Path.Path> =>
					Effect.gen(function* () {
						const good = lastGood.get(keyOf(sources.manifest, scope.code));
						if (good === undefined) return { _tag: "Refused", refusal, sources } as const;
						const path = yield* Path.Path;
						// Code that ran under an earlier grant is served again only while the grant still covers the very text it ran from:
						// re-granting at a newer digest (or removing the grant) must not keep the old code in force.
						if (
							scope.code === "run" &&
							good.sources.module !== undefined &&
							judgeCover(scope.grant, pinKeyOf(scope.grant.root, good.sources.manifest, path), good.sources.digest, "")
								.held !== undefined
						) {
							return { _tag: "Refused", refusal, sources } as const;
						}
						if (good.sources.module !== undefined) {
							const moduleReal = good.sources.module;
							const again = yield* Effect.result(
								confineReal(path.dirname(sources.manifest), moduleReal, { allowBase: false }),
							);
							if (again._tag === "Failure" || again.success !== moduleReal) {
								return { _tag: "Refused", refusal, sources } as const;
							}
						}
						// A profile that is served again is in use: it is the last to go, not the first.
						remember(scope.code, good);
						// The module the last good profile was imported from is still the one in force: it stays a source.
						const held = { ...sources, module: sources.module ?? good.sources.module };
						return { _tag: "Loaded", profile: good.profile, sources: held, retained: refusal } as const;
					});
				return ProfileResolver.of({
					resolveRules: makeRuleModules(),
					resolveExternal: (spec, requested) =>
						Effect.gen(function* () {
							const read = yield* readProfile(spec, requested);
							// Code runs only from files the current user owns: a manifest or module another user wrote holds the code.
							const files = [
								["the profile's manifest", read._tag === "Read" ? read.texts.manifestReal : read.sources?.manifest],
								["the profile's code module", read._tag === "Read" ? read.texts.entry?.real : read.sources?.module],
							] as const;
							const path = yield* Path.Path;
							const foreign =
								requested.code === "run" ? yield* foreignOwned(requested.owner, files, requested.grant) : undefined;
							// What the user granted: a profile with a code module is judged against the grant by the digest of what was read. The
							// digest is compared whatever the code state, so a context can say a tracked grant has drifted.
							const cover =
								read._tag === "Read" && read.texts.entry !== undefined
									? judgeCover(
											requested.grant,
											pinKeyOf(requested.grant.root, read.texts.manifestReal, path),
											read.revision,
											profileNameOf(read.texts),
										)
									: undefined;
							const grantHeld = requested.code === "run" && foreign === undefined ? cover?.held : undefined;
							const heldBecause =
								foreign !== undefined ? withForeignOwnerHint(foreign.because, foreign.foreign) : grantHeld?.because;
							const heldReason = foreign !== undefined ? ("owner" as const) : grantHeld?.reason;
							const scope: ProfileScope = heldBecause === undefined ? requested : { ...requested, code: "untrusted" };
							if (read._tag === "Refused") {
								return read.sources === undefined
									? ({ _tag: "Refused", refusal: read.refusal } as const)
									: yield* retain(scope, read.refusal, read.sources);
							}
							const { texts, revision, moduleDigest } = read;
							const sources = sourcesOf(texts, revision);
							// The texts go to the load alone and nothing holds them: the cache keeps outcomes.
							const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
							const outcome = yield* external.get(
								texts.manifestReal,
								revision,
								scope.code,
								loadTexts(scope, texts, moduleDigest).pipe(Effect.provideContext(services)),
							);
							if (outcome._tag === "Loaded") {
								const { profile, changed } = outcome;
								// A profile whose module changed while it was loading has no code: it is no good load to serve later under `run`.
								if (changed === undefined) remember(scope.code, { profile, sources });
								return {
									_tag: "Loaded",
									profile,
									sources,
									...(changed !== undefined
										? { heldBecause: changed.because, heldReason: changed.reason }
										: heldBecause === undefined
											? {}
											: { heldBecause, heldReason }),
									...(cover === undefined ? {} : { digestMatches: cover.matches }),
								} as const;
							}
							return yield* retain(scope, outcome.refusal, sources);
						}),
					held: () => ({ loads: external.held().length, lastGood: lastGood.size }),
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
