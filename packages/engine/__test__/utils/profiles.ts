import type { AnyCheck, OkfitConfig, PluginApi, PluginDefinition, ProfileDefinition } from "@okfit/core";
import { BUILTIN_PLUGINS } from "@okfit/profiles/builtin";
import type { Layer } from "effect";
import { Effect, Option } from "effect";
import type { LoadedProfile } from "../../src/plugins/compose.js";
import { builtinProfile } from "../../src/plugins/compose.js";
import type { PluginOrigin } from "../../src/plugins/load.js";
import type { PluginResolverShape } from "../../src/plugins/resolver.js";
import { PluginResolver } from "../../src/plugins/resolver.js";

/** What a plugin of a test defines, beside its name and its one profile. */
type Definition = Partial<Omit<PluginDefinition, "contract" | "name" | "profiles">>;

/** A test built-in: a plugin `name` whose one profile, `profile`, has the same name. */
const pluginOf = (name: string, definition: Definition, profile: ProfileDefinition = {}): PluginDefinition => ({
	contract: 1,
	name,
	...definition,
	profiles: { [name]: profile },
});

/**
 * A test built-in named `name`: a plugin with one type, one tag and a profile of its own name with a `lint` opinion, and no
 * check. The type and tag are named after the plugin so two fixtures differ in what they contribute.
 */
export const fixtureBuiltin = (
	name: string,
	definition: Definition = {},
	profile: ProfileDefinition = {},
): PluginDefinition =>
	pluginOf(
		name,
		{
			types: { [`${name}-type`]: { description: `A ${name} concept.` } },
			tags: { [`${name}-tag`]: { description: `A ${name} tag.` } },
			...definition,
		},
		{ lint: { status_missing: "warn" }, ...profile },
	);

/** The resolver over exactly `builtins`. */
export const resolverOver = (builtins: ReadonlyArray<PluginDefinition>): Layer.Layer<PluginResolver> =>
	PluginResolver.layer({ builtins });

/** The resolver the engine suites share: over the front ends' list, `BUILTIN_PLUGINS` of `@okfit/profiles/builtin`. */
export const testPlugins: Layer.Layer<PluginResolver> = resolverOver(BUILTIN_PLUGINS);

/** The profile `name` of the built-in plugins of the resolver in context; `None` when none of them has it. */
export const resolvedProfile = (name: string): Effect.Effect<Option.Option<LoadedProfile>, never, PluginResolver> =>
	PluginResolver.use(({ builtins }) =>
		Effect.map(builtins, (loaded) => Option.fromUndefinedOr(builtinProfile(loaded, name))),
	);

/**
 * `software-project` as the resolver loads it, for a test that gives a bundle a profile. Each run builds a resolver of
 * its own, so call it once per test and reuse the value: two calls are two loaded profiles, which an engine reads as a change.
 */
export const softwareProject: Effect.Effect<LoadedProfile> = resolvedProfile("software-project").pipe(
	Effect.map(Option.getOrThrow),
	Effect.provide(testPlugins),
);

/** The tables `software-project` contributes to a config (its types, tags, `[lint]`...), as the resolver loads them. */
export const softwareProjectConfig: OkfitConfig = Effect.runSync(softwareProject).config;

/** The `layout` of the `software-project` profile: what `okfit init` scaffolds under it. */
export const softwareProjectLayout = Option.getOrThrow(
	Option.fromNullishOr(Effect.runSync(softwareProject).definition.layout),
);

/**
 * One resolver over the front ends' list, for a test that resolves a profile along two paths and compares the results:
 * each `Effect.provide(testPlugins)` builds a resolver of its own that loads the profile anew (its checks are new
 * closures), so give both paths this one value with {@link withResolver} and the loaded profile is the same object.
 */
export const sharedResolver: Effect.Effect<PluginResolverShape> = PluginResolver.use(Effect.succeed).pipe(
	Effect.provide(testPlugins),
);

/** `program` with `resolver` as its plugin resolver, taking precedence over one an outer layer provides. */
export const withResolver =
	(resolver: PluginResolverShape) =>
	<A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, Exclude<R, PluginResolver>> =>
		Effect.provideService(program, PluginResolver, resolver);

/** A loaded profile written by hand, of a plugin `name` with these codes and checks: no loader judged it. */
export const givenProfile = (
	name: string,
	given: {
		readonly codes?: PluginDefinition["codes"];
		readonly checks?: ReadonlyArray<AnyCheck>;
		readonly config?: OkfitConfig;
		readonly origin?: PluginOrigin;
	} = {},
): LoadedProfile => ({
	name,
	plugin: {
		name,
		origin: given.origin ?? "builtin",
		definition: { contract: 1, name, ...(given.codes === undefined ? {} : { codes: given.codes }) },
		checks: given.checks ?? [],
	},
	definition: {},
	config: given.config ?? { extensions: {} },
});

/** `profile` with `checks` as those of its plugin. */
export const withChecks = (profile: LoadedProfile, checks: ReadonlyArray<AnyCheck>): LoadedProfile => ({
	...profile,
	plugin: { ...profile.plugin, checks },
});

/** A built-in with one probe check, `probe/late`, whose code is `warn` by default. */
export const probe = (definition: Definition = {}): PluginDefinition =>
	pluginOf("probe", {
		codes: { late: { description: "A late finding.", default: "warn" } },
		checks: (okfit) => [
			okfit.Check.make({
				id: "probe/late",
				codes: ["probe/late"],
				source: "profile",
				scope: "document",
				status: "implemented",
				kind: "memoized",
				reads: { document: okfit.Facts.Document },
				run: ({ file }) =>
					Effect.succeed([
						okfit.Diagnostic.make({
							file: file ?? "a.md",
							code: "probe/late",
							severity: "error",
							message: "late",
						}),
					]),
			}),
		],
		...definition,
	});

/**
 * A built-in `fz` whose one document check gives `fz/gate` findings whose message depends on the document's text, and
 * whose definition gives the code `off` by default: it runs only once the config sets `[lint.fz] gate` to a level.
 */
export const gated = (): PluginDefinition =>
	pluginOf("fz", {
		codes: { gate: { description: "A gated finding.", default: "off" } },
		checks: (okfit) => [
			okfit.Check.make({
				id: "fz/gate",
				codes: ["fz/gate"],
				source: "profile",
				scope: "document",
				status: "implemented",
				kind: "memoized",
				reads: { document: okfit.Facts.Document },
				run: ({ file, values }) =>
					Effect.succeed([
						okfit.Diagnostic.make({
							file: file ?? "a.md",
							code: "fz/gate",
							severity: "error",
							message: `text ${String(
								(values.document as { readonly concept?: { readonly document: { readonly source: string } } }).concept
									?.document.source.length,
							)}`,
						}),
					]),
			}),
		],
	});

/** `fz` as the resolver loads it, once per call: give the one value in every engine of a comparison. */
export const gatedProfile: Effect.Effect<LoadedProfile> = resolvedProfile("fz").pipe(
	Effect.map(Option.getOrThrow),
	Effect.provide(resolverOver([gated()])),
);

/**
 * A built-in `hx` whose one bundle check, `hx/c`, does whatever `run` says: third-party code as the runner meets it. Its
 * `run` gets the values the plugin's own `checks` receives.
 */
export const hostileBuiltin = (
	run: (okfit: PluginApi) => Effect.Effect<ReadonlyArray<unknown>, unknown>,
): PluginDefinition =>
	pluginOf("hx", {
		codes: { c: { description: "A hostile finding.", default: "error" } },
		checks: (okfit) => [
			okfit.Check.make({
				id: "hx/c",
				codes: ["hx/c"],
				source: "profile",
				scope: "bundle",
				status: "implemented",
				kind: "memoized",
				reads: {},
				run: () => run(okfit) as Effect.Effect<ReadonlyArray<never>>,
			}),
		],
	});

/** Text with an escape sequence, a right-to-left override and a line break: what a plugin's prose must not carry to a reader raw. */
export const HOSTILE_PROSE = `${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x202e)} x\ny`;

/**
 * A built-in `hx` that contributes the type `Note` (description, guidance and a field with a value described), the tag
 * `hx-tag` and the code `c`, every description holding {@link HOSTILE_PROSE} after `label`.
 */
export const hostileProseBuiltin = (label: string): PluginDefinition => {
	const prose = `${label} ${HOSTILE_PROSE}`;
	return pluginOf(
		"hx",
		{
			types: {
				Note: {
					description: prose,
					guidance: prose,
					fields: { owner: { description: prose, values: { gold: prose } } },
				},
			},
			tags: { "hx-tag": { description: prose } },
			codes: { c: { description: prose, default: "error" } },
		},
		{ description: prose },
	);
};
