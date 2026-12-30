import type { Fact, FactGraph, Source } from "@effected/facts";
import type {
	ConfigFileFacts,
	OverrideSelectors,
	ResolvedShape,
	ResolvedShapes,
	ResolvedStyle,
	Scaffolds,
	ScopedMarkdownSettings,
	TagRules,
	TypeRule,
	TypeRules,
	UnknownLintKey,
} from "@okfit/core";
import {
	OkfitConfig,
	Shape,
	Style,
	TYPE_RULE_KEYS,
	replacedKeyMessages,
	unknownFamilyKeys,
	unknownMarkdownRules,
} from "@okfit/core";
import { Equal, Option } from "effect";
import { scaffoldsOf } from "../config/scaffolds.js";
import type { CitedScope } from "../config/set.js";
import type { BundleInputs } from "../engine/events.js";
import { compositionOf, isIncomplete, knownPluginsOf } from "../plugins/compose.js";

/**
 * The settings of the markdown rules over a bundle, and what turns a bundle-relative path into the config's.
 *
 * @internal
 */
export interface MarkdownScope extends ScopedMarkdownSettings {
	readonly prefix: string;
}

/**
 * The narrow views of a bundle's config a check reads. Each is a fact over the bundle's inputs source that holds only
 * the part of the config its key names, under structural equality, so a change to any other key of the config leaves
 * its revision, and every check that read it, where they were. A root with no inputs reads as an empty config.
 *
 * @internal
 */
export interface ConfigFacts {
	/** `Facts.TypeRules`: the config's `concepts` table and, of each type, the `TYPE_RULE_KEYS`. */
	readonly typeRules: (root: string) => Fact<TypeRules>;
	/** `Facts.Shapes`: the resolved shape of every type that declares one. */
	readonly shapes: (root: string) => Fact<ResolvedShapes>;
	/** `Facts.Style`: the writing style the config selects of those of the bundle's plugins, resolved. */
	readonly style: (root: string) => Fact<ResolvedStyle | undefined>;
	/** `Facts.Tags`: the tag definitions and the required tags. */
	readonly tags: (root: string) => Fact<TagRules>;
	/** `Facts.Scaffolds`: each declared type's scaffold, resolved. */
	readonly scaffolds: (root: string) => Fact<Scaffolds>;
	/** `Facts.Actors`: the config's `actors` table. */
	readonly actors: (root: string) => Fact<OkfitConfig["actors"]>;
	/** `Facts.ConfigFile`: the unknown top-level keys and ignored nested ones, the stated `okf_version` and the config file's path. */
	readonly configFile: (root: string) => Fact<ConfigFileFacts>;
	/** `Facts.UnknownLintKeys`: the lint keys that set nothing under the bundle's profile and plugins, and a `[bundle] style` no style has. */
	readonly unknownLintKeys: (root: string) => Fact<ReadonlyArray<UnknownLintKey>>;
	/** `Facts.OverrideSelectors`: what each override selects, but for one whose `files` are the profile's. */
	readonly overrideSelectors: (root: string) => Fact<OverrideSelectors>;
	/** What `Facts.MarkdownSettings` is read from at each file (`fileFacts.ts`): the rules' settings and their overrides. */
	readonly markdownScope: (root: string) => Fact<MarkdownScope>;
	/** `Facts.NonConcepts`: the globs of `[bundle] non_concepts`. */
	readonly nonConcepts: (root: string) => Fact<ReadonlyArray<string> | undefined>;
	/** `EngineFacts.ProjectRoot`: the absolute project root; `""` for a root with no inputs. */
	readonly projectRoot: (root: string) => Fact<string>;
	/** `EngineFacts.CitedScope`: the directories that decide whether a cited file's digest may be taken. */
	readonly citedScope: (root: string) => Fact<CitedScope | undefined>;
	/** `EngineFacts.DeclaredReferences`: the names under `[references]`, sorted. */
	readonly declaredReferences: (root: string) => Fact<ReadonlyArray<string>>;
	/** Drops the root's members of every family. */
	readonly release: (root: string) => void;
}

/** One type's rule: its declaration reduced to core's `TYPE_RULE_KEYS`, a key that is not set left out (REC-8). */
const ruleOf = (declaration: NonNullable<OkfitConfig["types"]>[string]): TypeRule =>
	Object.fromEntries(
		TYPE_RULE_KEYS.flatMap((key) => (declaration[key] === undefined ? [] : [[key, declaration[key]]])),
	) as TypeRule;

/** The mark of rules that lack the definitions of a plugin that did not load. */
const incompleteOf = (inputs: BundleInputs): { readonly incomplete?: true } =>
	isIncomplete(compositionOf(inputs)) ? { incomplete: true } : {};

const NO_SHAPES: ResolvedShapes = new Map();

/**
 * The resolved shape of every type that declares one; a type whose shape is `false` or absent has no entry. A map, since
 * a type may be named `constructor` or `__proto__`.
 */
const resolvedShapesOf = (types: OkfitConfig["types"]): ResolvedShapes =>
	new Map(
		Object.entries(types ?? {}).flatMap(
			([name, declaration]): Array<[string, ResolvedShape]> =>
				Option.match(Shape.resolve(name, declaration.shape), {
					onNone: () => [],
					onSome: (shape) => [[name, shape]],
				}),
		),
	);

const NO_CONFIG_FILE: ConfigFileFacts = {
	extensionKeys: [],
	unknownPaths: [],
	replaced: [],
	okfVersion: undefined,
	path: undefined,
};

const NO_MARKDOWN: MarkdownScope = { rules: new Map(), overrides: [], prefix: "" };

const NO_OVERRIDES: OverrideSelectors = { prefix: "", entries: [] };

/**
 * What each override of the merged config selects, sorted by id, without those whose `files` are the profile's. Only a glob
 * can be dead, so `kinds` the project adds to a profile's override do not make the profile's globs its own.
 */
const selectorsOf = ({ config, profile }: BundleInputs): OverrideSelectors["entries"] => {
	const supplied = Option.getOrUndefined(profile)?.config.overrides ?? {};
	return Object.entries(config.overrides ?? {})
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.flatMap(([id, { files, kinds }]) => {
			// An own key: an id may be `constructor`.
			const own = Object.hasOwn(supplied, id) ? supplied[id] : undefined;
			if (own !== undefined && Equal.equals(own.files, files)) return [];
			return [{ id, ...(files === undefined ? {} : { files }), ...(kinds === undefined ? {} : { kinds }) }];
		});
};

/**
 * Builds the config projections over one fact graph. `inputsOf` names the source that holds a bundle's inputs, `prefixOf`
 * what a path relative to a bundle's root takes in front to be relative to its project root.
 *
 * @internal
 */
export const makeConfigFacts = (
	facts: FactGraph,
	inputsOf: (root: string) => Source<Option.Option<BundleInputs>>,
	prefixOf: (projectRoot: string, root: string) => string,
): ConfigFacts => {
	/** A family whose member for a root projects the root's inputs, or `none` when it has none. */
	const projection = <A>(name: string, none: A, project: (inputs: BundleInputs) => A) =>
		facts.family<A>(name, (root) => {
			const inputs = inputsOf(root);
			return (read) => Option.match(read(inputs), { onNone: () => none, onSome: project });
		});

	const typeRules = projection<TypeRules>("typeRules", { types: undefined, concepts: undefined }, (inputs) => ({
		types:
			inputs.config.types === undefined
				? undefined
				: Object.fromEntries(
						Object.entries(inputs.config.types).map(([name, declaration]) => [name, ruleOf(declaration)]),
					),
		concepts: inputs.config.concepts,
		...incompleteOf(inputs),
	}));
	const shapes = projection<ResolvedShapes>("shapes", NO_SHAPES, ({ config }) => resolvedShapesOf(config.types));
	const style = projection<ResolvedStyle | undefined>("style", undefined, (inputs) =>
		Style.resolve(compositionOf(inputs).styles, inputs.config.bundle),
	);
	const tags = projection<TagRules>("tags", { tags: undefined, required: undefined }, (inputs) => ({
		tags: inputs.config.tags,
		required: inputs.config.concepts?.tags?.required,
		...incompleteOf(inputs),
	}));
	// Each declared type's scaffold over the derived one. A `Result` and the error in it compare by what they hold, so a
	// scaffold rebuilt from the same declarations (or the same failure) moves nothing.
	const scaffolds = projection<Scaffolds>("scaffolds", {}, ({ config, profile }) => scaffoldsOf(config, profile));
	const actors = projection<OkfitConfig["actors"]>("actors", undefined, ({ config }) => config.actors);
	const configFile = projection<ConfigFileFacts>("configFile", NO_CONFIG_FILE, ({ config, configPath }) => ({
		extensionKeys: Object.keys(config.extensions),
		unknownPaths: Object.keys(config.unknownPaths ?? {}).sort(),
		replaced: replacedKeyMessages(config),
		okfVersion: config.okf_version,
		path: configPath,
	}));
	const unknownLintKeys = projection<ReadonlyArray<UnknownLintKey>>("unknownLintKeys", [], (inputs) => {
		const { config } = inputs;
		const composition = compositionOf(inputs);
		const plugins = knownPluginsOf(composition);
		return [
			...unknownFamilyKeys(config, plugins),
			...unknownMarkdownRules(config),
			...Style.unknown(composition.styles, config.bundle, plugins),
		];
	});
	const overrideSelectors = projection<OverrideSelectors>("overrideSelectors", NO_OVERRIDES, (inputs) => {
		const entries = selectorsOf(inputs);
		if (entries.length === 0) return NO_OVERRIDES;
		const selected = { prefix: prefixOf(inputs.projectRoot, inputs.root), entries };
		return inputs.config.markdown?.files === undefined ? selected : { ...selected, outside: true };
	});
	const markdownScope = projection<MarkdownScope>("markdownScope", NO_MARKDOWN, ({ config, projectRoot, root }) => {
		const scoped = OkfitConfig.scopedMarkdownSettings(config);
		return { ...scoped, prefix: scoped.overrides.length === 0 ? "" : prefixOf(projectRoot, root) };
	});
	const nonConcepts = projection<ReadonlyArray<string> | undefined>(
		"nonConcepts",
		undefined,
		({ config }) => config.bundle?.non_concepts,
	);

	const projectRoot = projection<string>("projectRoot", "", (inputs) => inputs.projectRoot);
	const citedScope = projection<CitedScope | undefined>("citedScope", undefined, (inputs) => inputs.citedScope);
	const declaredReferences = projection<ReadonlyArray<string>>("declaredReferences", [], ({ config }) =>
		Object.keys(config.references ?? {}).sort(),
	);

	return {
		declaredReferences: (root) => declaredReferences.get(root),
		projectRoot: (root) => projectRoot.get(root),
		citedScope: (root) => citedScope.get(root),
		typeRules: (root) => typeRules.get(root),
		shapes: (root) => shapes.get(root),
		style: (root) => style.get(root),
		tags: (root) => tags.get(root),
		scaffolds: (root) => scaffolds.get(root),
		actors: (root) => actors.get(root),
		configFile: (root) => configFile.get(root),
		unknownLintKeys: (root) => unknownLintKeys.get(root),
		overrideSelectors: (root) => overrideSelectors.get(root),
		markdownScope: (root) => markdownScope.get(root),
		nonConcepts: (root) => nonConcepts.get(root),
		release: (root) => {
			for (const family of [
				typeRules,
				shapes,
				style,
				tags,
				scaffolds,
				actors,
				configFile,
				unknownLintKeys,
				overrideSelectors,
				markdownScope,
				nonConcepts,
				projectRoot,
				citedScope,
				declaredReferences,
			])
				family.remove(root);
		},
	};
};
