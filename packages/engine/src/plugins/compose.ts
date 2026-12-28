import type { AnyCheck, KnownPlugin, OkfitConfig, PluginCode, PluginDeclaration, ProfileDefinition } from "@okfit/core";
import { Profile } from "@okfit/core";
import { Option } from "effect";
import type { ProfileSourceNote } from "../profiles/external.js";
import type { LoadedProfile } from "../profiles/load.js";
import { untrustedLine } from "../render/plainLine.js";
import type { LoadedPlugin } from "./load.js";
import type { PluginOutcome, PluginRefusal, PluginSources } from "./resolver.js";

/**
 * One plugin a bundle's config declares, and what became of it.
 *
 * @public
 */
export interface DeclaredPlugin {
	/** The key of its `[plugins.<name>]` table, which is the plugin's own name. */
	readonly name: string;
	readonly origin: "path" | "package";
	/** The `path` or the `package` as the config writes it, on one plain line. */
	readonly display: string;
	/** The version of its package: the installed one when it loaded, else the one the config declares. */
	readonly version?: string;
	/** `retained`: its module now says something that does not load, and the last version that did is in force. */
	readonly state: "loaded" | "retained" | "refused";
	/** Why it did not load, or why its current text is not in force. Absent when it loaded. */
	readonly refusal?: PluginRefusal;
	/** The plugin in force; absent when it was refused. */
	readonly plugin?: LoadedPlugin;
	/** The module it was read from: what a front end watches. */
	readonly sources?: PluginSources;
}

/** The codes of one namespace, by local name. @public */
export type DeclaredCodes = Readonly<Record<string, PluginCode>>;

/**
 * What a bundle gets from its profile and its plugins together: the one value the merge, the checks and the front ends read.
 *
 * @public
 */
export interface Composition {
	/**
	 * What is merged between okfit's defaults and the project's file: the types and tags taken from plugins, then the profile's
	 * tables over them, and every loaded plugin's styles as `<plugin>/<style>`. `undefined` when there is none of it.
	 */
	readonly config: OkfitConfig | undefined;
	/** The checks added to okfit's own: the profile's, then every loaded plugin's. */
	readonly checks: ReadonlyArray<AnyCheck>;
	/** The codes the profile and the loaded plugins declare, by namespace. */
	readonly codes: ReadonlyMap<string, DeclaredCodes>;
	/** Every declared plugin, by name in code-point order. */
	readonly plugins: ReadonlyArray<DeclaredPlugin>;
}

/**
 * Something wrong with what a config says of its plugins, as a finding on the file that says it.
 *
 * @internal
 */
export interface ComposeProblem {
	readonly code: PluginRefusal["code"] | "plugin-definition-clash" | "config-unknown-key";
	/** The plugin whose `[plugins.<name>]` table it is about; absent when it is about `[bundle] profile`. */
	readonly plugin?: string;
	readonly message: string;
}

const NO_CHECKS: ReadonlyArray<AnyCheck> = [];

/** The composition of a bundle with no profile and no plugin. @internal */
export const NOTHING_COMPOSED: Composition = { config: undefined, checks: NO_CHECKS, codes: new Map(), plugins: [] };

/** One value per profile, so a profile's list of checks is always the same list. */
const alone = new WeakMap<LoadedProfile, Composition>();

const compositionOfProfile = (profile: LoadedProfile): Composition => {
	const held = alone.get(profile);
	if (held !== undefined) return held;
	const made: Composition = {
		config: profile.config,
		checks: profile.checks,
		codes: new Map([[profile.manifest.profile.name, profile.manifest.codes ?? {}]]),
		plugins: [],
	};
	alone.set(profile, made);
	return made;
};

/**
 * What a bundle was composed of. A caller that resolved no plugins gives its profile alone, which is then all there is.
 *
 * @internal
 */
export const compositionOf = (bundle: {
	readonly profile: Option.Option<LoadedProfile>;
	readonly composition?: Composition | undefined;
}): Composition =>
	bundle.composition ?? Option.match(bundle.profile, { onNone: () => NOTHING_COMPOSED, onSome: compositionOfProfile });

/** The codes declared in the namespace of `code`; `undefined` for a code with none, and for a namespace nobody declares. @internal */
export const declaredCodesFor = ({ codes }: Composition, code: string): DeclaredCodes | undefined =>
	codes.get(code.slice(0, Math.max(0, code.indexOf("/"))));

/** Every declared code, qualified with its namespace. @internal */
export const qualifiedCodes = ({ codes }: Composition): ReadonlyArray<string> =>
	[...codes].flatMap(([namespace, declared]) => Object.keys(declared).map((name) => Profile.qualify(namespace, name)));

/** The declared plugins as core's checks of a config's names take them. @internal */
export const knownPluginsOf = ({ plugins }: Composition): ReadonlyArray<KnownPlugin> =>
	plugins.map(({ name, plugin }) => ({
		name,
		codes: plugin === undefined ? undefined : Object.keys(plugin.definition.codes ?? {}),
		styles: plugin === undefined ? undefined : Object.keys(plugin.definition.styles ?? {}),
	}));

/** Whether a declared plugin did not load, so nobody knows every type, tag and code of the bundle. @internal */
export const isIncomplete = ({ plugins }: Composition): boolean => plugins.some(({ state }) => state === "refused");

/** The modules of the plugins as config sources to watch. @internal */
export const pluginNotesOf = ({ plugins }: Composition): ReadonlyArray<ProfileSourceNote> =>
	plugins.flatMap(({ sources, refusal }) =>
		sources === undefined
			? []
			: [{ manifest: sources.module, digest: sources.digest, refusal: refusal?.message, role: "plugin" as const }],
	);

/** `a` before `b` in code-point order. Plugin names are ASCII, where code units and code points agree. */
const byName = (a: { readonly name: string }, b: { readonly name: string }): number =>
	a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** The plugin and the profile of a qualified name (`<plugin>/<profile>`); `undefined` for a bare one. @internal */
export const qualifiedProfile = (name: string): { readonly plugin: string; readonly profile: string } | undefined => {
	const at = name.indexOf("/");
	return at < 0 ? undefined : { plugin: name.slice(0, at), profile: name.slice(at + 1) };
};

/** The own entry `key` of `record`: a name may be `constructor`. */
const own = <A>(record: Readonly<Record<string, A>> | undefined, key: string): A | undefined =>
	record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/** `its <what> are "a", "b"`, or that it has none. */
const held = (what: string, names: ReadonlyArray<string>, none = `it has no ${what}`): string =>
	names.length === 0 ? none : `its ${what}s are ${names.map((name) => `"${name}"`).join(", ")}`;

const KINDS = ["types", "tags"] as const;
type Kind = (typeof KINDS)[number];
const SINGULAR = { types: "type", tags: "tag" } as const;

/** The definitions of a plugin that `names` lists; all of them when it lists none. A name it does not define is left out. */
const pick = <A>(
	defined: Readonly<Record<string, A>> | undefined,
	names: ReadonlyArray<string> | undefined,
): Readonly<Record<string, A>> =>
	names === undefined
		? (defined ?? {})
		: Object.fromEntries(
				names.flatMap((name) => {
					const definition = own(defined, name);
					return definition === undefined ? [] : [[name, definition]];
				}),
			);

/** A profile of a plugin as the engine holds any profile: named `<plugin>/<profile>`, its codes the plugin's. */
const profileOf = (plugin: LoadedPlugin, name: string, chosen: ProfileDefinition): LoadedProfile => {
	const { definition } = plugin;
	const { description, types, tags, docs_presets, layout, ...tables } = chosen;
	const defined = {
		...tables,
		...(definition.styles === undefined ? {} : { styles: definition.styles }),
		...(definition.types === undefined ? {} : { types: pick(definition.types, types) }),
		...(definition.tags === undefined ? {} : { tags: pick(definition.tags, tags) }),
	};
	return {
		name: `${plugin.name}/${name}`,
		origin: plugin.origin,
		...(plugin.display === undefined ? {} : { path: plugin.display }),
		manifest: {
			profile: {
				name: plugin.name,
				contract: definition.contract,
				...(plugin.version === undefined ? {} : { version: plugin.version }),
				...(description === undefined ? {} : { description }),
			},
			...defined,
			...(definition.codes === undefined ? {} : { codes: definition.codes }),
			...(layout === undefined ? {} : { layout }),
			...(docs_presets === undefined ? {} : { docs_presets }),
		},
		config: { ...defined, extensions: {} },
		// The plugin's checks are its own, and run whether or not its profile is chosen.
		checks: NO_CHECKS,
		code: plugin.checks.length === 0 ? "none" : "ran",
	};
};

/** What a config asks for and what was found, for {@link compose}. @internal */
export interface ComposeInput {
	/** `[bundle] profile` as a name, `undefined` when it is a table. */
	readonly requested: string | undefined;
	/** The profile that is no plugin's: a built-in one, or the one a table names. */
	readonly profile: Option.Option<LoadedProfile>;
	readonly declared: Readonly<Record<string, PluginDeclaration>>;
	/** What the resolver answered for each declared plugin. */
	readonly outcomes: ReadonlyMap<string, PluginOutcome>;
}

/** What {@link compose} answers. @internal */
export interface Composed {
	/** The profile in force: the one given, or that of a plugin. */
	readonly profile: Option.Option<LoadedProfile>;
	readonly composition: Composition;
	/** Each plugin that did not load, then what is wrong with what the config says. */
	readonly problems: ReadonlyArray<ComposeProblem>;
}

const declaredPlugin = (
	name: string,
	declaration: PluginDeclaration,
	outcome: PluginOutcome,
	profile: LoadedProfile | undefined,
): DeclaredPlugin => {
	const origin = declaration.path === undefined ? "package" : "path";
	const display = untrustedLine(declaration.path ?? declaration.package ?? "");
	const plugin = outcome._tag === "Loaded" ? outcome.plugin : undefined;
	const version = plugin === undefined ? declaration.version : plugin.version;
	// Two owners of one namespace: neither the codes nor the checks of the two could be told apart.
	const taken: PluginRefusal | undefined =
		plugin !== undefined && profile?.manifest.profile.name === name
			? {
					code: "plugin-unloadable",
					message: `[plugins.${name}] ${origin} "${display}": the bundle's profile has the same name, so their codes could not be told apart: choose another profile, or remove the plugin`,
				}
			: undefined;
	const refusal = taken ?? (outcome._tag === "Loaded" ? outcome.retained : outcome.refusal);
	const inForce = taken === undefined ? plugin : undefined;
	return {
		name,
		origin,
		display,
		...(version === undefined ? {} : { version }),
		state: inForce === undefined ? "refused" : refusal === undefined ? "loaded" : "retained",
		...(refusal === undefined ? {} : { refusal }),
		...(inForce === undefined ? {} : { plugin: inForce }),
		...(outcome.sources === undefined ? {} : { sources: outcome.sources }),
	};
};

/** The profile of a plugin that `requested` names, or why there is none; neither when it is no plugin's to answer. */
const chosenProfile = (
	requested: string | undefined,
	found: boolean,
	plugins: ReadonlyArray<DeclaredPlugin>,
): { readonly profile?: LoadedProfile; readonly problem?: string } => {
	if (requested === undefined || requested === "none" || found) return {};
	const named = `[bundle] profile = "${requested}"`;
	const name = qualifiedProfile(requested);
	if (name === undefined) {
		const holders = plugins.filter(({ plugin }) => own(plugin?.definition.profiles, requested) !== undefined);
		if (holders.length === 0) return {};
		const spellings = holders.map((holder) => `"${holder.name}/${requested}"`).join(" or ");
		return {
			problem: `${named}: a bare name is one of okfit's own profiles; for the plugin's profile write ${spellings}`,
		};
	}
	const declared = plugins.find((plugin) => plugin.name === name.plugin);
	if (declared === undefined) {
		const names = plugins.map((plugin) => `"${plugin.name}"`).join(", ");
		return {
			problem: `${named}: no plugin named "${name.plugin}" is declared in [plugins] (${names === "" ? "it declares none" : `it declares ${names}`}), so the bundle validates against the defaults`,
		};
	}
	const { plugin } = declared;
	// A plugin that did not load is a finding already.
	if (plugin === undefined) return {};
	const definition = own(plugin.definition.profiles, name.profile);
	if (definition !== undefined) return { profile: profileOf(plugin, name.profile, definition) };
	return {
		problem: `${named}: the plugin "${name.plugin}" has no such profile (${held("profile", Object.keys(plugin.definition.profiles ?? {}))}), so the bundle validates against the defaults`,
	};
};

/** One source of types and tags: the bundle's profile, or a plugin that lists some in its declaration. */
interface DefinitionSource extends Pick<OkfitConfig, Kind> {
	/** `undefined` for the profile. */
	readonly plugin: string | undefined;
	readonly label: string;
}

/** The definitions of one kind that are in force, the first source of each name winning, and each name with several sources. */
const winners = <K extends Kind>(kind: K, sources: ReadonlyArray<DefinitionSource>) => {
	const definitions = new Map<string, NonNullable<OkfitConfig[K]>[string]>();
	const holders = new Map<string, Array<DefinitionSource>>();
	for (const source of sources) {
		for (const [name, definition] of Object.entries(source[kind] ?? {})) {
			const sharing = holders.get(name);
			if (sharing === undefined) {
				holders.set(name, [source]);
				definitions.set(name, definition as NonNullable<OkfitConfig[K]>[string]);
			} else sharing.push(source);
		}
	}
	const clashes = [...holders].flatMap(([name, sharing]): ReadonlyArray<ComposeProblem> => {
		const [winner, loser] = sharing;
		if (winner === undefined || loser?.plugin === undefined) return [];
		const used =
			winner.plugin === undefined
				? "the profile's definition is used"
				: `that of ${winner.label} is used, the first by name`;
		return [
			{
				code: "plugin-definition-clash",
				plugin: loser.plugin,
				message: untrustedLine(
					`the ${SINGULAR[kind]} "${name}" is defined by ${sharing.map(({ label }) => label).join(" and ")}: ${used}; leave it out of the \`${kind}\` list of all but one`,
				),
			},
		];
	});
	return { definitions: Object.fromEntries(definitions), clashes };
};

/** The names a declaration lists that its plugin does not define. */
const undefinedNames = (declaration: PluginDeclaration, plugin: LoadedPlugin): ReadonlyArray<ComposeProblem> =>
	KINDS.flatMap((kind) => {
		const defined = plugin.definition[kind];
		const singular = SINGULAR[kind];
		return [...new Set(declaration[kind] ?? [])]
			.filter((name) => own<unknown>(defined, name) === undefined)
			.map((name) => ({
				code: "config-unknown-key" as const,
				plugin: plugin.name,
				message: untrustedLine(
					`[plugins.${plugin.name}] ${kind} lists "${name}", a ${singular} the plugin does not define (${held(singular, Object.keys(defined ?? {}))})`,
				),
			}));
	});

/**
 * Puts a bundle's profile and the plugins its config declares together. Pure: what loaded and what the config says go in, one
 * value comes out, and the order of the tables in the file changes nothing of it.
 *
 * @remarks
 * - `<plugin>/<profile>` picks the profile of a plugin. It brings the types and tags it lists, or all of the plugin's, and the
 *   `types` and `tags` of that plugin's own declaration are added to those.
 * - Any other plugin gives the types and tags its declaration lists, and nothing without a list.
 * - A type or a tag two sources define is reported once and taken whole from one: the profile, else the plugin whose name is
 *   first in code-point order.
 * - Every loaded plugin gives its checks, its codes and its styles, chosen or not.
 *
 * @internal
 */
export const compose = ({ requested, profile: given, declared, outcomes }: ComposeInput): Composed => {
	const names = Object.keys(declared);
	const chosen = Option.getOrUndefined(given);
	const plugins = names
		.flatMap((name) => {
			const declaration = own(declared, name);
			const outcome = outcomes.get(name);
			return declaration === undefined || outcome === undefined
				? []
				: [declaredPlugin(name, declaration, outcome, chosen)];
		})
		.sort(byName);
	const { profile: ofPlugin, problem } = chosenProfile(requested, chosen !== undefined, plugins);
	const wrongProfile: ReadonlyArray<ComposeProblem> =
		problem === undefined ? [] : [{ code: "config-unknown-key", message: untrustedLine(problem) }];
	const profile = ofPlugin ?? chosen;
	const alonePart = compositionOf({ profile: Option.fromUndefinedOr(profile) });
	if (plugins.length === 0) return { profile: given, composition: alonePart, problems: wrongProfile };

	const loaded = plugins.flatMap(({ plugin }) => (plugin === undefined ? [] : [plugin]));
	const taken = (plugin: LoadedPlugin): Pick<OkfitConfig, Kind> => {
		const { types = [], tags = [] } = own(declared, plugin.name) ?? {};
		return { types: pick(plugin.definition.types, types), tags: pick(plugin.definition.tags, tags) };
	};
	const owner = ofPlugin === undefined ? undefined : loaded.find(({ name }) => name === ofPlugin.manifest.profile.name);
	const added = owner === undefined ? {} : taken(owner);
	const sources: ReadonlyArray<DefinitionSource> = [
		...(profile === undefined
			? []
			: [
					{
						plugin: undefined,
						label: `the profile "${profile.name}"`,
						types: { ...added.types, ...profile.config.types },
						tags: { ...added.tags, ...profile.config.tags },
					},
				]),
		...loaded
			.filter((plugin) => plugin !== owner)
			.map((plugin) => ({ plugin: plugin.name, label: `the plugin "${plugin.name}"`, ...taken(plugin) })),
	];
	const types = winners("types", sources);
	const tags = winners("tags", sources);
	const styles = {
		...profile?.config.styles,
		...Object.fromEntries(
			loaded.flatMap(({ name, definition }) =>
				Object.entries(definition.styles ?? {}).map(([style, rules]) => [`${name}/${style}`, rules] as const),
			),
		),
	};
	const some = (table: object): boolean => Object.keys(table).length > 0;
	const config: OkfitConfig = {
		...(profile?.config ?? { extensions: {} }),
		...(some(types.definitions) ? { types: types.definitions } : {}),
		...(some(tags.definitions) ? { tags: tags.definitions } : {}),
		...(some(styles) ? { styles } : {}),
	};
	const lists = [alonePart.checks, ...loaded.map(({ checks }) => checks)].filter((checks) => checks.length > 0);
	return {
		profile: Option.fromUndefinedOr(profile),
		composition: {
			config: profile === undefined && Object.keys(config).length === 1 ? undefined : config,
			checks: lists.length > 1 ? lists.flat() : (lists[0] ?? NO_CHECKS),
			codes: new Map([
				...alonePart.codes,
				...loaded.map(({ name, definition }) => [name, definition.codes ?? {}] as const),
			]),
			plugins,
		},
		problems: [
			...plugins.flatMap(({ name, refusal }) => (refusal === undefined ? [] : [{ ...refusal, plugin: name }])),
			...wrongProfile,
			...loaded.flatMap((plugin) => {
				const declaration = own(declared, plugin.name);
				return declaration === undefined ? [] : undefinedNames(declaration, plugin);
			}),
			...types.clashes,
			...tags.clashes,
		],
	};
};
