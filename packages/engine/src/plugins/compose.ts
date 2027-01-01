import type { AnyCheck, KnownPlugin, OkfitConfig, PluginCode, PluginDeclaration, ProfileDefinition } from "@okfit/core";
import { Plugin, StyleBook } from "@okfit/core";
import { Option } from "effect";
import { errorLine, untrustedLine } from "../render/plainLine.js";
import type { LoadedPlugin } from "./load.js";
import type { ModuleSourceNote } from "./moduleFile.js";
import type { PluginOutcome, PluginPlace, PluginRefusal, PluginSources } from "./resolver.js";
import { refusalMessage } from "./resolver.js";

/**
 * The profile a bundle chose, as its plugin gives it. One plugin gives one value for each of its profiles, so bundles that
 * share a profile hold the same object.
 *
 * @public
 */
export interface LoadedProfile {
	/** The bare name for a profile of a built-in plugin, else `<plugin>/<profile>`: what a report names. */
	readonly name: string;
	readonly plugin: LoadedPlugin;
	readonly definition: ProfileDefinition;
	/**
	 * What it brings as the partial config merged as `DEFAULTS < profile < file`: its own tables, and the types and tags it
	 * takes of its plugin.
	 */
	readonly config: OkfitConfig;
}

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
	/** Its table as the config writes it; for the project's own copy in another repository's bundle, the project's, with the bundle's `types` and `tags`. */
	readonly declaration: PluginDeclaration;
	/** The version of its package: the installed one when it loaded, else the one the config declares. */
	readonly version?: string;
	/** `retained`: its module now says something that does not load, and the last version that did is in force. */
	readonly state: "loaded" | "retained" | "refused";
	/**
	 * Why it did not load, or why its current text is not in force. Absent when it loaded, and when it was `refused` because the
	 * resolution runs no plugin's code (`withoutPluginCode`).
	 */
	readonly refusal?: PluginRefusal;
	/** The plugin in force; absent when it was refused. */
	readonly plugin?: LoadedPlugin;
	/** The module it was read from, or the files whose coming would repair it: what a front end watches. */
	readonly sources?: PluginSources;
	/** Where the copy of its package that is used is; absent for a plugin that is a file, and when there is no such copy. */
	readonly place?: PluginPlace;
}

/** The codes of one namespace, by local name. @public */
export type DeclaredCodes = Readonly<Record<string, PluginCode>>;

/** Which plugin gives each definition of {@link Composition.config}, by the name it has there. @public */
export interface DefinitionOwners {
	readonly types: ReadonlyMap<string, string>;
	readonly tags: ReadonlyMap<string, string>;
}

/**
 * What a bundle gets from its profile and its plugins together: the one value the merge, the checks and the front ends read.
 *
 * @public
 */
export interface Composition {
	/**
	 * What is merged between okfit's defaults and the project's file: the types and tags taken from plugins, then the profile's
	 * tables over them. `undefined` when there is none of it.
	 */
	readonly config: OkfitConfig | undefined;
	/**
	 * The writing styles of the plugins okfit ships, whichever profile was chosen, then of every declared plugin that loaded, in
	 * the order the config declares them. Bundles with the same plugins hold the same book.
	 */
	readonly styles: StyleBook;
	/** The plugin each type and tag of `config` was taken from: of a clash, the one whose definition is used. */
	readonly owners: DefinitionOwners;
	/** The checks added to okfit's own: those of every plugin in force. */
	readonly checks: ReadonlyArray<AnyCheck>;
	/** The codes the plugins in force declare, by namespace. */
	readonly codes: ReadonlyMap<string, DeclaredCodes>;
	/** The plugins in force: the built-in one the bundle's profile is of, then every declared one that loaded. */
	readonly loaded: ReadonlyArray<LoadedPlugin>;
	/** Every declared plugin, by name in code-point order. */
	readonly plugins: ReadonlyArray<DeclaredPlugin>;
}

/**
 * Something wrong with what a config says of its plugins, as a finding on the file that says it.
 *
 * @internal
 */
export interface ComposeProblem {
	readonly code: PluginRefusal["code"] | "plugin-definition-clash" | "plugin-style-invalid" | "config-unknown-key";
	/** The plugin whose `[plugins.<name>]` table it is about; absent when it is about `[bundle] profile`. */
	readonly plugin?: string;
	readonly message: string;
}

/**
 * Whether one of `problems` is about `[bundle] profile`. Such a finding says what to write instead, so nothing warns of
 * the same name on stderr.
 *
 * @internal
 */
export const reportsProfile = (problems: ReadonlyArray<ComposeProblem>): boolean =>
	problems.some(({ plugin }) => plugin === undefined);

const NO_CHECKS: ReadonlyArray<AnyCheck> = [];

/** The books made so far, by the plugins they are made of, one step for each plugin, then by the names that did not load. */
interface HeldBook {
	readonly after: WeakMap<LoadedPlugin, HeldBook>;
	readonly books: Map<string, StyleBook>;
}

/** How many lists of names that did not load one list of plugins keeps a book for. */
const HELD_LISTS = 16;

const newHeld = (): HeldBook => ({ after: new WeakMap(), books: new Map() });
const books = newHeld();

/**
 * The book of the styles of `plugins`, beside the declared ones named in `notLoaded`. The same two lists always give the same
 * one while it is held, so compositions still compare; past `HELD_LISTS` the oldest is dropped.
 */
const bookOf = (plugins: ReadonlyArray<LoadedPlugin>, notLoaded: ReadonlyArray<string> = []): StyleBook => {
	let held = books;
	for (const plugin of plugins) {
		const next = held.after.get(plugin) ?? newHeld();
		held.after.set(plugin, next);
		held = next;
	}
	const key = JSON.stringify(notLoaded);
	const found = held.books.get(key);
	if (found !== undefined) return found;
	const made = StyleBook.of(
		plugins.map(({ origin, definition }) => ({ ...definition, builtin: origin === "builtin" })),
		notLoaded,
	);
	const [oldest] = held.books.keys();
	if (oldest !== undefined && held.books.size >= HELD_LISTS) held.books.delete(oldest);
	held.books.set(key, made);
	return made;
};

/** The composition of a bundle with no profile and no plugin. @internal */
export const NOTHING_COMPOSED: Composition = {
	config: undefined,
	styles: StyleBook.empty,
	owners: { types: new Map(), tags: new Map() },
	checks: NO_CHECKS,
	codes: new Map(),
	loaded: [],
	plugins: [],
};

/**
 * What a project with no bundle of its own shows of its plugins: the ones it declares, for the bundles it mounts, and nothing
 * they give, since there is no bundle to give it to.
 *
 * @public
 */
export const pluginsAlone = ({ plugins }: Composition): Composition => ({ ...NOTHING_COMPOSED, plugins });

/** The codes and the checks of the plugins in force. One plugin's checks are always the same list. */
const givenBy = (loaded: ReadonlyArray<LoadedPlugin>): Pick<Composition, "checks" | "codes" | "loaded"> => {
	const lists = loaded.flatMap(({ checks }) => (checks.length === 0 ? [] : [checks]));
	return {
		checks: lists.length > 1 ? lists.flat() : (lists[0] ?? NO_CHECKS),
		codes: new Map(loaded.map(({ name, definition }) => [name, definition.codes ?? {}])),
		loaded,
	};
};

/** Every definition of `table` as one of `plugin`. */
const allOf = (plugin: LoadedPlugin, table: object | undefined): ReadonlyArray<readonly [string, string]> =>
	Object.keys(table ?? {}).map((name) => [name, plugin.name]);

/** One value per profile. */
const alone = new WeakMap<LoadedProfile, Composition>();

const compositionOfProfile = (profile: LoadedProfile): Composition => {
	const held = alone.get(profile);
	if (held !== undefined) return held;
	const { config, plugin } = profile;
	const made: Composition = {
		config,
		styles: bookOf([plugin]),
		owners: {
			types: new Map(allOf(plugin, config.types)),
			tags: new Map(allOf(plugin, config.tags)),
		},
		...givenBy([plugin]),
		plugins: [],
	};
	alone.set(profile, made);
	return made;
};

/**
 * What a bundle was composed of. A caller that resolved no plugins gives its profile alone, whose plugin is
 * then all there is.
 *
 * @internal
 */
export const compositionOf = (bundle: {
	readonly profile: Option.Option<LoadedProfile>;
	readonly composition?: Composition | undefined;
}): Composition =>
	bundle.composition ?? Option.match(bundle.profile, { onNone: () => NOTHING_COMPOSED, onSome: compositionOfProfile });

/**
 * What a bundle whose config declares no plugin gets: its profile, and the writing styles of every plugin okfit ships,
 * whatever the profile.
 *
 * @public
 */
export const shippedComposition = (
	builtins: ReadonlyArray<LoadedPlugin>,
	profile: Option.Option<LoadedProfile>,
): Composition => {
	const composition = compositionOf({ profile });
	const styles = bookOf(builtins);
	return styles === composition.styles ? composition : { ...composition, styles };
};

/** The codes declared in the namespace of `code`; `undefined` for a code with none, and for a namespace nobody declares. @internal */
export const declaredCodesFor = ({ codes }: Composition, code: string): DeclaredCodes | undefined =>
	codes.get(code.slice(0, Math.max(0, code.indexOf("/"))));

/** Every declared code, qualified with its namespace. @internal */
export const qualifiedCodes = ({ codes }: Composition): ReadonlyArray<string> =>
	[...codes].flatMap(([namespace, declared]) => Object.keys(declared).map((name) => Plugin.qualify(namespace, name)));

/** The plugins of a bundle as core's checks of a config's names take them. @internal */
export const knownPluginsOf = ({ loaded, plugins }: Composition): ReadonlyArray<KnownPlugin> => [
	...loaded.map(({ name, definition }) => ({
		name,
		codes: Object.keys(definition.codes ?? {}),
		profiles: Object.keys(definition.profiles ?? {}),
	})),
	...plugins.flatMap(({ name, plugin }) =>
		plugin === undefined ? [{ name, codes: undefined, profiles: undefined }] : [],
	),
];

/** Whether a declared plugin did not load, so nobody knows every type, tag and code of the bundle. @internal */
export const isIncomplete = ({ plugins }: Composition): boolean => plugins.some(({ state }) => state === "refused");

/** The modules of the plugins as config sources to watch. @internal */
export const pluginNotesOf = ({ plugins }: Composition): ReadonlyArray<ModuleSourceNote> =>
	plugins.flatMap(({ sources, refusal }) =>
		sources === undefined
			? []
			: [{ ...sources, role: "plugin" as const, ...(refusal === undefined ? {} : { refusal: refusal.message }) }],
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

/** The profiles built so far, by the plugin they are of. */
const built = new WeakMap<LoadedPlugin, Map<string, LoadedProfile>>();

/** The profile `name` of `plugin`; `undefined` when it has none of that name. */
const profileOf = (plugin: LoadedPlugin, name: string): LoadedProfile | undefined => {
	const profiles = built.get(plugin) ?? new Map<string, LoadedProfile>();
	built.set(plugin, profiles);
	const held = profiles.get(name);
	const chosen = own(plugin.definition.profiles, name);
	if (held !== undefined || chosen === undefined) return held;
	const { definition } = plugin;
	const { description: _, types, tags, docs_presets: _presets, layout: _layout, ...tables } = chosen;
	const made: LoadedProfile = {
		name: plugin.origin === "builtin" ? name : `${plugin.name}/${name}`,
		plugin,
		definition: chosen,
		config: {
			...tables,
			...(definition.types === undefined ? {} : { types: pick(definition.types, types) }),
			...(definition.tags === undefined ? {} : { tags: pick(definition.tags, tags) }),
			extensions: {},
		},
	};
	profiles.set(name, made);
	return made;
};

/**
 * The names of the profiles okfit ships, in the order its plugins list them: what a prompt may offer.
 *
 * @public
 */
export const builtinProfileNames = (builtins: ReadonlyArray<LoadedPlugin>): ReadonlyArray<string> =>
	builtins.flatMap(({ definition }) => Object.keys(definition.profiles ?? {}));

/**
 * The profile okfit ships that `requested` names, bare (`software-project`) or in full (`okfit/software-project`);
 * `undefined` for any other name.
 *
 * @public
 */
export const builtinProfile = (builtins: ReadonlyArray<LoadedPlugin>, requested: string): LoadedProfile | undefined => {
	const name = qualifiedProfile(requested) ?? { plugin: undefined, profile: requested };
	for (const plugin of builtins) {
		const found =
			name.plugin === undefined || name.plugin === plugin.name ? profileOf(plugin, name.profile) : undefined;
		if (found !== undefined) return found;
	}
	return undefined;
};

/** What a config asks for and what was found, for {@link compose}. @internal */
export interface ComposeInput {
	/** `[bundle] profile`, or the default's name. */
	readonly requested: string;
	/** The plugins okfit ships. One of them is in force when the bundle's profile is of it. */
	readonly builtins: ReadonlyArray<LoadedPlugin>;
	readonly declared: Readonly<Record<string, PluginDeclaration>>;
	/** What the resolver answered for each declared plugin. */
	readonly outcomes: ReadonlyMap<string, PluginOutcome>;
}

/** What {@link compose} answers. @internal */
export interface Composed {
	/** The profile in force. */
	readonly profile: Option.Option<LoadedProfile>;
	readonly composition: Composition;
	/** Each plugin that did not load, then what is wrong with what the config says. */
	readonly problems: ReadonlyArray<ComposeProblem>;
}

const declaredPlugin = (
	name: string,
	declaration: PluginDeclaration,
	outcome: PluginOutcome,
	builtin: boolean,
): DeclaredPlugin => {
	const origin = declaration.path === undefined ? "package" : "path";
	const display = untrustedLine(declaration.path ?? declaration.package ?? "");
	const plugin = outcome._tag === "Loaded" ? outcome.plugin : undefined;
	const version =
		(outcome._tag === "Located" ? outcome.version : undefined) ??
		(plugin === undefined ? declaration.version : plugin.version);
	// Two owners of one namespace: neither the codes nor the checks of the two could be told apart.
	const reason =
		"okfit ships a plugin of that name, so their codes could not be told apart: give the plugin another name";
	const taken: PluginRefusal | undefined =
		plugin !== undefined && builtin
			? { code: "plugin-unloadable", reason, message: refusalMessage(name, origin, display, reason) }
			: undefined;
	const refusal =
		taken ?? (outcome._tag === "Loaded" ? outcome.retained : outcome._tag === "Refused" ? outcome.refusal : undefined);
	const inForce = taken === undefined ? plugin : undefined;
	return {
		name,
		origin,
		display,
		declaration,
		...(version === undefined ? {} : { version }),
		state: inForce === undefined ? "refused" : refusal === undefined ? "loaded" : "retained",
		...(refusal === undefined ? {} : { refusal }),
		...(inForce === undefined ? {} : { plugin: inForce }),
		...(outcome._tag === "Located" || outcome.sources === undefined ? {} : { sources: outcome.sources }),
		...(outcome.place === undefined ? {} : { place: outcome.place }),
	};
};

/** The profile `requested` names, or why there is none; neither when another place says so. */
const chosenProfile = (
	requested: string,
	builtins: ReadonlyArray<LoadedPlugin>,
	plugins: ReadonlyArray<DeclaredPlugin>,
): { readonly profile?: LoadedProfile; readonly problem?: string } => {
	if (requested === "none") return {};
	const shipped = builtinProfile(builtins, requested);
	if (shipped !== undefined) return { profile: shipped };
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
	const plugin = builtins.find((builtin) => builtin.name === name.plugin) ?? declared?.plugin;
	if (plugin === undefined) {
		// A declared plugin that did not load is a finding already.
		if (declared !== undefined) return {};
		const names = plugins.map((other) => `"${other.name}"`).join(", ");
		return {
			problem: `${named}: no plugin named "${name.plugin}" is declared in [plugins] (${names === "" ? "it declares none" : `it declares ${names}`}), so the bundle validates against the defaults`,
		};
	}
	const profile = profileOf(plugin, name.profile);
	if (profile !== undefined) return { profile };
	return {
		problem: `${named}: the plugin "${name.plugin}" has no such profile (${held("profile", Object.keys(plugin.definition.profiles ?? {}))}), so the bundle validates against the defaults`,
	};
};

/** One source of types and tags: the bundle's profile, or a plugin that lists some in its declaration. */
interface DefinitionSource extends Pick<OkfitConfig, Kind> {
	/** The plugin that gives them: the profile's own, for the profile. */
	readonly plugin: string;
	readonly isProfile: boolean;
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
		if (winner === undefined || loser === undefined) return [];
		const used = winner.isProfile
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
	const owners = new Map(
		[...holders].flatMap(([name, [winner]]) => (winner === undefined ? [] : [[name, winner.plugin]])),
	);
	return { definitions: Object.fromEntries(definitions), owners, clashes };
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
 * value comes out, and the order of the tables in the file decides one thing alone: what a plugin's `style_graph` is given.
 *
 * @remarks
 * - A bare name picks a profile okfit ships and `<plugin>/<profile>` that of any plugin. It brings the types and tags it lists, or all of the plugin's, and the
 *   `types` and `tags` of that plugin's own declaration are added to those.
 * - Any other plugin gives the types and tags its declaration lists, and nothing without a list.
 * - A type or a tag two sources define is reported once and taken whole from one: the profile, else the plugin whose name is
 *   first in code-point order.
 * - Every declared plugin that loaded gives its checks and its codes, chosen or not. One okfit ships gives them when the
 *   profile is of it, so a bundle that chose another profile gets nothing it did not name.
 * - The writing styles are those of every plugin okfit ships, then of every declared plugin that loaded: a style does nothing
 *   until a bundle selects it. What a `style_graph` throws or returns is a problem like any other.
 *
 * @internal
 */
export const compose = ({ requested, builtins, declared, outcomes }: ComposeInput): Composed => {
	const names = Object.keys(declared);
	const plugins = names
		.flatMap((name) => {
			const declaration = own(declared, name);
			const outcome = outcomes.get(name);
			return declaration === undefined || outcome === undefined
				? []
				: [
						declaredPlugin(
							name,
							declaration,
							outcome,
							builtins.some((builtin) => builtin.name === name),
						),
					];
		})
		.sort(byName);
	const { profile, problem } = chosenProfile(requested, builtins, plugins);
	const wrongProfile: ReadonlyArray<ComposeProblem> =
		problem === undefined ? [] : [{ code: "config-unknown-key", message: untrustedLine(problem) }];
	const inForce = Option.fromUndefinedOr(profile);
	if (plugins.length === 0) {
		return { profile: inForce, composition: shippedComposition(builtins, inForce), problems: wrongProfile };
	}

	const loaded = plugins.flatMap(({ plugin }) => (plugin === undefined ? [] : [plugin]));
	const taken = (plugin: LoadedPlugin): Pick<OkfitConfig, Kind> => {
		const { types = [], tags = [] } = own(declared, plugin.name) ?? {};
		return { types: pick(plugin.definition.types, types), tags: pick(plugin.definition.tags, tags) };
	};
	const owner = profile?.plugin;
	const added = owner === undefined ? {} : taken(owner);
	const sources: ReadonlyArray<DefinitionSource> = [
		...(profile === undefined
			? []
			: [
					{
						plugin: profile.plugin.name,
						isProfile: true,
						label: `the profile "${profile.name}"`,
						types: { ...added.types, ...profile.config.types },
						tags: { ...added.tags, ...profile.config.tags },
					},
				]),
		...loaded
			.filter((plugin) => plugin !== owner)
			.map((plugin) => ({
				plugin: plugin.name,
				isProfile: false,
				label: `the plugin "${plugin.name}"`,
				...taken(plugin),
			})),
	];
	const types = winners("types", sources);
	const tags = winners("tags", sources);
	const styles = bookOf(
		[...builtins, ...names.flatMap((name) => loaded.filter((plugin) => plugin.name === name))],
		plugins.flatMap(({ name, plugin }) => (plugin === undefined ? [name] : [])),
	);
	const some = (table: object): boolean => Object.keys(table).length > 0;
	const config: OkfitConfig = {
		...(profile?.config ?? { extensions: {} }),
		...(some(types.definitions) ? { types: types.definitions } : {}),
		...(some(tags.definitions) ? { tags: tags.definitions } : {}),
	};
	return {
		profile: inForce,
		composition: {
			config: profile === undefined && Object.keys(config).length === 1 ? undefined : config,
			styles,
			owners: { types: types.owners, tags: tags.owners },
			...givenBy(owner?.origin === "builtin" ? [owner, ...loaded] : loaded),
			plugins,
		},
		problems: [
			...plugins.flatMap(({ name, refusal }) =>
				refusal === undefined ? [] : [{ code: refusal.code, message: refusal.message, plugin: name }],
			),
			...wrongProfile,
			...loaded.flatMap((plugin) => {
				const declaration = own(declared, plugin.name);
				return declaration === undefined ? [] : undefinedNames(declaration, plugin);
			}),
			...types.clashes,
			...tags.clashes,
			...styles.problems.map(({ plugin, message }) => ({
				code: "plugin-style-invalid" as const,
				plugin,
				message: errorLine(`the plugin "${plugin}": ${message}`),
			})),
		],
	};
};
