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
	"Returns one bundle's resolved okfit configuration: project root, bundle root, profile, agent actor, every concept type and tag, docs_presets (the profile's Surface templates), checks (each validation check's severity and status) and config_states. Optional bundle name; default the project's own bundle. Call this first, before filtering or writing any concept.";
("Returns one bundle's resolved okfit configuration: project root, bundle root, active profile, agent actor, every concept type and tag the config declares, docs_presets, the active profile's Surface templates (empty without a profile), checks, every validation check with its resolved severity and status (implemented, planned, unavailable, disabled-by-config or disabled-by-front-end), and config_states, whether each config file read is committed or rejected. Takes an optional bundle name; default the project's own bundle. Call this first, before filtering or writing any concept, to learn which names exist.");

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
		const envelope = contextEnvelope({
			projectRoot: entry.projectRoot,
			bundleRoot: entry.root,
			configPath: entry.configPath ?? null,
			profile: Option.match(entry.profile, { onNone: () => null, onSome: (p) => p.name }),
			profileRequested: entry.profileName,
			indexPath: "",
			indexExists: false,
			config: entry.config,
		});
		// Pure over the config and the profile: no engine is started, so no check carries a `last_run`.
		const checks = describeChecks({ config: entry.config, profile: entry.profile });
		const vocabulary = cleanVocabulary(envelope.types, envelope.tags, isOwnName(set, entry.name));
		const docsPresets = Option.match(entry.profile, { onNone: () => [], onSome: (p) => p.docsPresets });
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
			// Every source this call read is committed: a rejected config fails the call before it gets here.
			config_states: describeConfigStates(set.sources).map((state) => ({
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
