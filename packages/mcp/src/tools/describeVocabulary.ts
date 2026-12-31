import { UntrustedText } from "@effected/kit";
import type {
	ContextMarkdownRule,
	ContextScaffold,
	ContextShape,
	ContextTag,
	ContextType,
	ProfileProse,
} from "@okfit/engine";
import {
	contextEnvelope,
	describeChecks,
	describeConfigStates,
	describeProfile,
	describeSecrets,
	isProfileProse,
} from "@okfit/engine";

import { Effect, Option } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { declaredKey, unknownName } from "../internal/declaredNames.js";

import { isOwnName, resolveProject, selectEntry } from "../internal/servedSet.js";

import { unattributedLine, untrustedLine } from "../internal/untrustedText.js";
import type { DescribeVocabularyParams } from "../schema/tools.js";
import { DescribeVocabularySuccess, DescribeVocabularyParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Returns one bundle's okfit configuration in brief: roots, profile, plugins, agent actor, writing style, tags and every concept type. Call this before filtering or writing any concept, with types: the types you will write, for each one's guidance, fields, scaffold and body sections. include adds the lint codes, checks, markdown rules or docs presets, which are long.";

/** How a caller gets the rest, in every answer: an agent that knows only the brief one reads it there. */
const MORE =
	'Call again with types: ["<name>"] for a type\'s guidance, fields, scaffold and body sections, and with include: any of checks, codes, docs_presets, markdown_rules.';

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @internal
 */
export const describeVocabulary = Tool.make("describe_vocabulary", {
	description: DESCRIPTION,
	parameters: Params,
	success: DescribeVocabularySuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Describe okfit vocabulary")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

const nullable = <A, B>(value: A | null, map: (value: A) => B): B | null => (value === null ? null : map(value));

/**
 * A type's scaffold made safe to hand an agent: the file pattern and every option and value name go through
 * `UntrustedText.verbatim` (an agent passes them back to `okfit new`), and the descriptions are what `describeProfile`
 * returned (a profile's already cleaned, the project's own as written) in the project's own bundle, one plain line
 * each in a mounted bundle's.
 */
const cleanScaffold = (scaffold: ContextScaffold | null, own: boolean): ContextScaffold | null => {
	if (scaffold === null) return null;
	const description = (text: string): string => (own ? text : untrustedLine(text));
	return {
		file: UntrustedText.verbatim(scaffold.file),
		options: scaffold.options.map((option) => ({
			...option,
			name: UntrustedText.verbatim(option.name),
			description: description(option.description),
			values: nullable(option.values, (values) =>
				values.map((value) => ({
					name: UntrustedText.verbatim(value.name),
					description: description(value.description),
				})),
			),
		})),
	};
};

/**
 * A type's shape made safe to hand an agent. Its headings and aliases are what `describeProfile` returned (a profile's
 * already cleaned, the project's own as written) in the project's own bundle, one plain line each in a mounted
 * bundle's. A note is one plain line already, and the rest is okfit's own words, numbers and ids, which are lower-case
 * words joined by hyphens.
 */
const cleanShape = (shape: ContextShape | null, own: boolean): ContextShape | null =>
	shape === null || own
		? shape
		: {
				...shape,
				sections: shape.sections.map((section) => ({
					...section,
					heading: untrustedLine(section.heading),
					aliases: section.aliases.map(untrustedLine),
				})),
			};

/** A setting of a markdown rule with every string in it, keys included, made safe to hand an agent and to write back. */
const cleanSetting = (value: unknown): unknown =>
	typeof value === "string"
		? UntrustedText.verbatim(value)
		: Array.isArray(value)
			? value.map(cleanSetting)
			: typeof value === "object" && value !== null
				? cleanSettings(value)
				: value;

const cleanSettings = (settings: object): Record<string, unknown> =>
	Object.fromEntries(
		Object.entries(settings).map(([key, value]) => [UntrustedText.verbatim(key), cleanSetting(value)]),
	);

/** A markdown rule made safe to hand an agent: its settings and globs are a config's text, the rest is okfit's own words or names. */
const cleanMarkdownRule = ({ settings, overrides, ...rule }: ContextMarkdownRule): ContextMarkdownRule => ({
	...rule,
	...(settings === undefined ? {} : { settings: cleanSettings(settings) }),
	...(overrides === undefined
		? {}
		: {
				overrides: overrides.map(({ files, settings: set, ...override }) => ({
					...override,
					...(files === undefined ? {} : { files: files.map(UntrustedText.verbatim) }),
					...(set === undefined ? {} : { settings: cleanSettings(set) }),
				})),
			}),
});

/**
 * The vocabulary a config declares, made safe to hand an agent. Every name (a type, a tag, a field, a required field,
 * an allowed value) is something an agent passes back, so it goes through `UntrustedText.verbatim`, whichever bundle's config
 * it is. The prose (descriptions and authoring guidance) the project's own config wrote stays as written; a mounted
 * bundle's is another repository's text, and so is any prose a profile wrote, in the project's own bundle too
 * (`prose`, which entries a profile contributed): descriptions are one plain line of at most 500 characters, guidance
 * one plain line of at most 2000.
 */
const cleanVocabulary = (
	types: ReadonlyArray<ContextType>,
	tags: ReadonlyArray<ContextTag>,
	own: boolean,
	prose: ProfileProse,
): { readonly types: ReadonlyArray<ContextType>; readonly tags: ReadonlyArray<ContextTag> } => {
	/** Whether the string at `path` is the project's own words: its own bundle's, and no profile's. */
	const ours = (...path: ReadonlyArray<string>): boolean => own && !isProfileProse(prose, ...path);
	const description = (text: string, ...path: ReadonlyArray<string>): string =>
		ours(...path) ? text : untrustedLine(text);
	return {
		types: types.map((type) => ({
			name: UntrustedText.verbatim(type.name),
			description: nullable(type.description, (text) => description(text, "types", type.name, "description")),
			guidance: nullable(type.guidance, (text) =>
				ours("types", type.name, "guidance") ? text : unattributedLine(text),
			),
			required: nullable(type.required, (names) => names.map(UntrustedText.verbatim)),
			require_verified: type.require_verified,
			origin: type.origin,
			plugin: type.plugin,
			scaffold: cleanScaffold(type.scaffold, own),
			// One plain line already; a mounted bundle's is cut like its other prose.
			scaffold_error: nullable(type.scaffold_error, (text) => (own ? text : untrustedLine(text))),
			pending: type.pending.map(UntrustedText.verbatim),
			shape: cleanShape(type.shape, own),
			fields: type.fields.map((field) => ({
				name: UntrustedText.verbatim(field.name),
				description: description(field.description, "types", type.name, "fields", field.name, "description"),
				kind: field.kind,
				values: nullable(field.values, (values) =>
					values.map((value) => ({
						name: UntrustedText.verbatim(value.name),
						description: description(value.description, "types", type.name, "fields", field.name, "values", value.name),
					})),
				),
			})),
		})),
		tags: tags.map((tag) => ({
			name: UntrustedText.verbatim(tag.name),
			description: nullable(tag.description, (text) => description(text, "tags", tag.name, "description")),
			origin: tag.origin,
			plugin: tag.plugin,
		})),
	};
};

/** @internal */
export const handleDescribeVocabulary = (projectRoot: string, params: DescribeVocabularyParams) =>
	Effect.gen(function* () {
		// The config and the set are enough: describing a bundle never loads it.
		const { set } = yield* resolveProject(projectRoot);
		const entry = yield* selectEntry(set, params.bundle, { allowAbsentOwn: true });
		if (isBundleRefusal(entry)) return entry;
		const own = isOwnName(set, entry.name);
		const include = new Set(params.include);
		const names = { own, name: entry.name };
		const declared = entry.config.types;
		const wanted = new Set(
			yield* Effect.forEach(params.types ?? [], (type) =>
				Effect.flatMap(declaredKey("type", declared, type, names), (key) =>
					Object.hasOwn(declared ?? {}, key)
						? Effect.succeed(key)
						: Effect.fail(unknownName("type", type, Object.keys(declared ?? {}), names)),
				),
			),
		);
		// Nothing is run, so no check carries a `last_run`; the secret scanner is made and closed, to say whether it can be.
		const checks = include.has("checks")
			? describeChecks({
					config: entry.config,
					profile: entry.profile,
					composition: entry.composition,
					secretsPolicy: entry.secretsPolicy,
					ruleModules: entry.ruleModules,
					secrets: Option.getOrUndefined(yield* describeSecrets(entry)),
				})
			: [];
		// Every config file this call read is committed (a rejected one fails the call); a plugin whose current text was refused is listed rejected.
		const configStates = describeConfigStates(
			set.sources,
			[],
			set.bundles.flatMap((bundle) => bundle.moduleSources),
		);
		const profileDescription = describeProfile({
			config: entry.config,
			profile: entry.profile,
			composition: entry.composition,
			profileProse: entry.profileProse,
		});
		const envelope = contextEnvelope({
			projectRoot: entry.projectRoot,
			bundleRoot: entry.root,
			configPath: entry.configPath ?? null,
			profile: Option.match(entry.profile, { onNone: () => null, onSome: (p) => p.name }),
			profileRequested: entry.profileName,
			indexPath: "",
			indexExists: false,
			config: entry.config,
			checks,
			configStates,
			profileDescription,
		});
		const vocabulary = cleanVocabulary(envelope.types, envelope.tags, own, entry.profileProse);
		const docsPresets = Option.match(entry.profile, {
			onNone: () => [],
			onSome: (p) => p.definition.docs_presets ?? [],
		});
		return {
			ok: true as const,
			bundle: entry.name,
			project_root: UntrustedText.verbatim(envelope.project_root),
			bundle_root: UntrustedText.verbatim(entry.root),
			config_path: envelope.config_path === null ? null : UntrustedText.verbatim(envelope.config_path),
			profile: nullable(envelope.profile, UntrustedText.verbatim),
			profile_requested: nullable(envelope.profile_requested, UntrustedText.verbatim),
			profile_plugin: envelope.profile_plugin,
			// The profile's own words and the plugins' rows are one plain line each already.
			profile_description: envelope.profile_description,
			plugins: envelope.plugins,
			agent: nullable(envelope.actors.agent, UntrustedText.verbatim),
			types: vocabulary.types.map(({ name, description, required, require_verified, origin }) => ({
				name,
				description,
				required,
				require_verified,
				origin,
			})),
			...(params.types === undefined
				? {}
				: { type_details: vocabulary.types.filter((_, index) => wanted.has(envelope.types[index]?.name ?? "")) }),
			tags: vocabulary.tags,
			// Its texts are one plain line each already.
			...(envelope.style === undefined
				? {}
				: { style: { ...envelope.style, lookup: "find_style_rules with name or word" } }),
			more: MORE,
			config_states: configStates.map((state) => ({
				...state,
				path: UntrustedText.verbatim(state.path),
			})),
			...(include.has("markdown_rules") ? { markdown_rules: envelope.markdown_rules.map(cleanMarkdownRule) } : {}),
			...(include.has("codes")
				? {
						codes: envelope.codes.map((code) => ({
							...code,
							code: UntrustedText.verbatim(code.code),
							owner: UntrustedText.verbatim(code.owner),
							description: untrustedLine(code.description),
						})),
					}
				: {}),
			...(include.has("checks") ? { checks } : {}),
			...(include.has("docs_presets")
				? {
						docs_presets: docsPresets.map((preset) => ({
							// A preset is a profile's data, third-party text whichever bundle it is shown for.
							name: untrustedLine(preset.name),
							description: untrustedLine(preset.description),
							additive: preset.additive,
							surfaces: preset.surfaces.map((s) => ({ file: s.file, frontmatter: { ...s.frontmatter }, body: s.body })),
						})),
					}
				: {}),
		};
	});
