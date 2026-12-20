import { UntrustedText } from "@effected/kit";
import type { ContextTag, ContextType } from "@okfit/engine";
import { contextEnvelope, describeChecks, describeConfigStates } from "@okfit/engine";

import { Effect, Option } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { isOwnName, resolveSet, selectEntry } from "../internal/servedSet.js";

import { unattributedLine, untrustedLine } from "../internal/untrustedText.js";
import type { DescribeVocabularyParams } from "../schema/tools.js";
import { DescribeVocabularySuccess, DescribeVocabularyParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Returns one bundle's resolved okfit configuration: roots, profile, agent actor, every concept type and tag, docs_presets (the profile's Surface templates), checks (each check's severity and status, never when it last ran) and config_states (each config file: committed, or rejected with its reason). Optional bundle name. Call this first, before filtering or writing any concept.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @public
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
 * The vocabulary a config declares, made safe to hand an agent. Every name (a type, a tag, a field, a required field,
 * an allowed value) is something an agent passes back, so it goes through `UntrustedText.verbatim`, whichever bundle's config
 * it is. The prose (descriptions and authoring guidance) of the project's own config stays as written; a mounted
 * bundle's is another repository's text: descriptions are one plain line of at most 500 characters, guidance one plain
 * line of at most 2000.
 */
const cleanVocabulary = (
	types: ReadonlyArray<ContextType>,
	tags: ReadonlyArray<ContextTag>,
	own: boolean,
): { readonly types: ReadonlyArray<ContextType>; readonly tags: ReadonlyArray<ContextTag> } => {
	const description = (text: string): string => (own ? text : untrustedLine(text));
	return {
		types: types.map((type) => ({
			name: UntrustedText.verbatim(type.name),
			description: nullable(type.description, description),
			guidance: nullable(type.guidance, (text) => (own ? text : unattributedLine(text))),
			required: nullable(type.required, (names) => names.map(UntrustedText.verbatim)),
			require_verified: type.require_verified,
			fields: type.fields.map((field) => ({
				name: UntrustedText.verbatim(field.name),
				description: description(field.description),
				kind: field.kind,
				values: nullable(field.values, (values) =>
					values.map((value) => ({
						name: UntrustedText.verbatim(value.name),
						description: description(value.description),
					})),
				),
			})),
		})),
		tags: tags.map((tag) => ({
			name: UntrustedText.verbatim(tag.name),
			description: nullable(tag.description, description),
		})),
	};
};

/** @public */
export const handleDescribeVocabulary = (projectRoot: string, params: DescribeVocabularyParams) =>
	Effect.gen(function* () {
		// The config and the set are enough: describing a bundle never loads it.
		const set = yield* resolveSet(projectRoot);
		const entry = yield* selectEntry(set, params.bundle, { allowAbsentOwn: true });
		if (isBundleRefusal(entry)) return entry;
		// Pure over the config and the profile: no engine is started, so no check carries a `last_run`.
		const checks = describeChecks({ config: entry.config, profile: entry.profile });
		// Every source this call read is committed: a rejected config fails the call before it gets here.
		const configStates = describeConfigStates(set.sources);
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
		});
		const vocabulary = cleanVocabulary(envelope.types, envelope.tags, isOwnName(set, entry.name));
		// LEGACY(task-5): the typed presets ride on the legacy parts until the manifest's `[[docs_presets]]` is the source.
		const docsPresets = Option.match(entry.profile, { onNone: () => [], onSome: (p) => p.legacy?.docsPresets ?? [] });
		return {
			ok: true as const,
			bundle: entry.name,
			project_root: UntrustedText.verbatim(envelope.project_root),
			bundle_root: UntrustedText.verbatim(entry.root),
			config_path: envelope.config_path === null ? null : UntrustedText.verbatim(envelope.config_path),
			profile: nullable(envelope.profile, UntrustedText.verbatim),
			profile_requested: nullable(envelope.profile_requested, UntrustedText.verbatim),
			agent: nullable(envelope.actors.agent, UntrustedText.verbatim),
			types: vocabulary.types,
			tags: vocabulary.tags,
			checks,
			config_states: configStates.map((state) => ({
				...state,
				path: UntrustedText.verbatim(state.path),
			})),
			docs_presets: docsPresets.map((preset) => ({
				name: preset.name,
				description: preset.description,
				additive: preset.additive,
				surfaces: preset.surfaces.map((s) => ({ file: s.file, frontmatter: s.frontmatter, body: s.body })),
			})),
		};
	});
