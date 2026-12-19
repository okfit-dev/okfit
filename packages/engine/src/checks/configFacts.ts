import type { ConfigFileFacts, OkfitConfig, ScaffoldRules, TagRules, TypeRule, TypeRules } from "@okfit/core";
import { Scaffold } from "@okfit/core";
import { Option } from "effect";
import type { BundleInputs } from "../engine/events.js";
import type { Fact, FactGraph, Source } from "../facts/FactGraph.js";

/**
 * The narrow views of a bundle's config a check reads. Each is a fact over the bundle's inputs source that holds only
 * the part of the config its key names, under structural equality, so a change to any other key of the config leaves
 * its revision, and every check that read it, where they were. A root with no inputs reads as an empty config.
 *
 * @internal
 */
export interface ConfigFacts {
	/** `Facts.TypeRules`: the config's `concepts` table and the keys of each type that today's checks read. */
	readonly typeRules: (root: string) => Fact<TypeRules>;
	/** `Facts.Tags`: the tag definitions and the required tags. */
	readonly tags: (root: string) => Fact<TagRules>;
	/** `Facts.Scaffolds`: each declared type's scaffold, resolved. */
	readonly scaffolds: (root: string) => Fact<ScaffoldRules>;
	/** `Facts.Actors`: the config's `actors` table. */
	readonly actors: (root: string) => Fact<OkfitConfig["actors"]>;
	/** `Facts.ConfigFile`: the unknown top-level keys and ignored nested ones, the stated `okf_version` and the config file's path. */
	readonly configFile: (root: string) => Fact<ConfigFileFacts>;
	/** `Facts.NonConcepts`: the globs of `[bundle] non_concepts`. */
	readonly nonConcepts: (root: string) => Fact<ReadonlyArray<string> | undefined>;
	/** `EngineFacts.ProjectRoot`: the absolute project root; `""` for a root with no inputs. */
	readonly projectRoot: (root: string) => Fact<string>;
	/** Drops the root's members of every family. */
	readonly release: (root: string) => void;
}

/**
 * The type keys `Facts.TypeRules` carries: the ones today's core checks read. An allow-list, so a key a later family adds
 * under `[types.<Name>]` (`scaffold` now, a shape or a style later) is left out of it by default and gets a projection of
 * its own, and editing it reruns no check that reads the type rules (REC-8).
 */
const TYPE_RULE_KEYS = ["description", "guidance", "required", "require_verified", "fields"] as const;

/** One type's rule: its declaration reduced to {@link TYPE_RULE_KEYS}, a key that is not set left out. */
const ruleOf = (declaration: NonNullable<OkfitConfig["types"]>[string]): TypeRule =>
	Object.fromEntries(
		TYPE_RULE_KEYS.flatMap((key) => (declaration[key] === undefined ? [] : [[key, declaration[key]]])),
	) as TypeRule;

const NO_CONFIG_FILE: ConfigFileFacts = { extensionKeys: [], unknownPaths: [], okfVersion: undefined, path: undefined };

/**
 * Builds the config projections over one fact graph. `inputsOf` names the source that holds a bundle's inputs.
 *
 * @internal
 */
export const makeConfigFacts = (
	facts: FactGraph,
	inputsOf: (root: string) => Source<Option.Option<BundleInputs>>,
): ConfigFacts => {
	/** A family whose member for a root projects the root's inputs, or `none` when it has none. */
	const projection = <A>(name: string, none: A, project: (inputs: BundleInputs) => A) =>
		facts.family<A>(name, (root) => {
			const inputs = inputsOf(root);
			return (read) => Option.match(read(inputs), { onNone: () => none, onSome: project });
		});

	const typeRules = projection<TypeRules>("typeRules", { types: undefined, concepts: undefined }, ({ config }) => ({
		types:
			config.types === undefined
				? undefined
				: Object.fromEntries(Object.entries(config.types).map(([name, declaration]) => [name, ruleOf(declaration)])),
		concepts: config.concepts,
	}));
	const tags = projection<TagRules>("tags", { tags: undefined, required: undefined }, ({ config }) => ({
		tags: config.tags,
		required: config.concepts?.tags?.required,
	}));
	// Each declared type's scaffold over the derived one. A type the profile's layout puts in a directory gets its derived
	// file pattern there. A `Result` and the error in it compare by what they hold, so a scaffold rebuilt from the same
	// declarations (or the same failure) moves nothing.
	const scaffolds = projection<ScaffoldRules>("scaffolds", {}, ({ config, profile }) => {
		const directories = new Map(
			Option.match(profile, {
				onNone: () => [],
				onSome: ({ manifest }) =>
					(manifest.layout?.directories ?? []).map(({ directory, type }) => [type, directory] as const),
			}),
		);
		return Object.fromEntries(
			Object.keys(config.types ?? {}).map((name) => {
				const directory = directories.get(name);
				return [name, Scaffold.of(name, config, directory === undefined ? {} : { directory })];
			}),
		);
	});
	const actors = projection<OkfitConfig["actors"]>("actors", undefined, ({ config }) => config.actors);
	const configFile = projection<ConfigFileFacts>("configFile", NO_CONFIG_FILE, ({ config, configPath }) => ({
		extensionKeys: Object.keys(config.extensions),
		unknownPaths: Object.keys(config.unknownPaths ?? {}).sort(),
		okfVersion: config.okf_version,
		path: configPath,
	}));
	const nonConcepts = projection<ReadonlyArray<string> | undefined>(
		"nonConcepts",
		undefined,
		({ config }) => config.bundle?.non_concepts,
	);

	const projectRoot = projection<string>("projectRoot", "", (inputs) => inputs.projectRoot);

	return {
		projectRoot: (root) => projectRoot.get(root),
		typeRules: (root) => typeRules.get(root),
		tags: (root) => tags.get(root),
		scaffolds: (root) => scaffolds.get(root),
		actors: (root) => actors.get(root),
		configFile: (root) => configFile.get(root),
		nonConcepts: (root) => nonConcepts.get(root),
		release: (root) => {
			for (const family of [typeRules, tags, scaffolds, actors, configFile, nonConcepts, projectRoot])
				family.remove(root);
		},
	};
};
