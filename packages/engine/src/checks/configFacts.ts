import type { ConfigFileFacts, OkfitConfig, ResolvedShape, ResolvedShapes, TypeRules } from "@okfit/core";
import { Shape } from "@okfit/core";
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
	/** `Facts.TypeRules`: the config's `types` tables cut to the keys the rules read (`typeRulesOf`), and `concepts`. */
	readonly typeRules: (root: string) => Fact<TypeRules>;
	/** `Facts.Shapes`: the resolved shape of every type that declares one. */
	readonly shapes: (root: string) => Fact<ResolvedShapes>;
	/** `Facts.Actors`: the config's `actors` table. */
	readonly actors: (root: string) => Fact<OkfitConfig["actors"]>;
	/** `Facts.ConfigFile`: the unknown top-level keys, the stated `okf_version` and the config file's path. */
	readonly configFile: (root: string) => Fact<ConfigFileFacts>;
	/** `Facts.NonConcepts`: the globs of `[bundle] non_concepts`. */
	readonly nonConcepts: (root: string) => Fact<ReadonlyArray<string> | undefined>;
	/** `EngineFacts.ProjectRoot`: the absolute project root; `""` for a root with no inputs. */
	readonly projectRoot: (root: string) => Fact<string>;
	/** Drops the root's members of every family. */
	readonly release: (root: string) => void;
}

const NO_SHAPES: ResolvedShapes = {};

/** The keys of a type's declaration the checks that read `Facts.TypeRules` use: the allow-list of `typeRulesOf`. */
const TYPE_RULE_KEYS = ["required", "require_verified", "fields"] as const;

/** Each type's declaration cut to {@link TYPE_RULE_KEYS}, so an edit of any other key moves no reader of the rules. */
const typeRulesOf = (types: NonNullable<OkfitConfig["types"]>): NonNullable<TypeRules["types"]> =>
	Object.fromEntries(
		Object.entries(types).map(([name, declaration]) => [
			name,
			Object.fromEntries(
				TYPE_RULE_KEYS.filter((key) => declaration[key] !== undefined).map((key) => [key, declaration[key]]),
			),
		]),
	);

/** The resolved shape of every type that declares one; a type whose shape is `false` or absent has none. */
const resolveShapes = (types: OkfitConfig["types"]): ResolvedShapes =>
	Object.fromEntries(
		Object.entries(types ?? {}).flatMap(([name, declaration]): Array<[string, ResolvedShape]> => {
			const resolved = Shape.resolve(name, declaration.shape);
			return Option.isSome(resolved) ? [[name, resolved.value]] : [];
		}),
	);

const NO_CONFIG_FILE: ConfigFileFacts = { extensionKeys: [], okfVersion: undefined, path: undefined };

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
		types: config.types === undefined ? undefined : typeRulesOf(config.types),
		concepts: config.concepts,
	}));
	const shapes = projection<ResolvedShapes>("shapes", NO_SHAPES, ({ config }) => resolveShapes(config.types));
	const actors = projection<OkfitConfig["actors"]>("actors", undefined, ({ config }) => config.actors);
	const configFile = projection<ConfigFileFacts>("configFile", NO_CONFIG_FILE, ({ config, configPath }) => ({
		extensionKeys: [...Object.keys(config.extensions), ...Object.keys(config.unknownKeys ?? {})],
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
		shapes: (root) => shapes.get(root),
		actors: (root) => actors.get(root),
		configFile: (root) => configFile.get(root),
		nonConcepts: (root) => nonConcepts.get(root),
		release: (root) => {
			for (const family of [typeRules, shapes, actors, configFile, nonConcepts, projectRoot]) family.remove(root);
		},
	};
};
