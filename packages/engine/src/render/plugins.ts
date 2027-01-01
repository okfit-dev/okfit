import { Schema } from "effect";
import { compositionOf } from "../plugins/compose.js";
import { untrustedLine } from "./plainLine.js";

/**
 * What became of a plugin: `loaded`; `retained`, an earlier version runs because the current one does not load; or
 * `refused`, it did not load and nothing of it is in force.
 *
 * @public
 */
export const ContextPluginState = Schema.Literals(["loaded", "retained", "refused"]);
/** @public */
export type ContextPluginState = typeof ContextPluginState.Type;

/**
 * One plugin of a bundle. `origin` is `builtin` for one okfit ships, `path` for a file and `package` for an npm package;
 * `declared_as` is that path or package as the config writes it, `null` for a built-in one. `version` is the installed
 * package's when it loaded, else the one the config declares, `null` when there is none. `description` is what the plugin that
 * runs says it is, its own prose, and `null` when it says nothing or none runs. `reason` says why `state` is not
 * `loaded`, and is `null` when it is. Every string is one plain line of at most 500 characters.
 *
 * @public
 */
export const ContextPlugin = Schema.Struct({
	name: Schema.String,
	origin: Schema.Literals(["builtin", "path", "package"]),
	declared_as: Schema.NullOr(Schema.String),
	version: Schema.NullOr(Schema.String),
	description: Schema.NullOr(Schema.String),
	state: ContextPluginState,
	reason: Schema.NullOr(Schema.String),
});
/** @public */
export type ContextPlugin = typeof ContextPlugin.Type;

/**
 * The plugins of a bundle: the one okfit ships that its profile is of, then every one its config declares, by name, whether or not it
 * loaded. Pure.
 *
 * @internal
 */
export const describePlugins = (bundle: Parameters<typeof compositionOf>[0]): ReadonlyArray<ContextPlugin> => {
	const { loaded, plugins } = compositionOf(bundle);
	const line = (text: string | undefined): string | null => (text === undefined ? null : untrustedLine(text));
	return [
		...loaded
			.filter((plugin) => !plugins.some((declared) => declared.plugin === plugin))
			.map((plugin) => ({
				name: untrustedLine(plugin.name),
				origin: plugin.origin,
				declared_as: line(plugin.display),
				version: line(plugin.version),
				description: line(plugin.definition.description),
				state: "loaded" as const,
				reason: null,
			})),
		...plugins.map(({ name, origin, display, version, plugin, state, refusal }) => ({
			name: untrustedLine(name),
			origin,
			declared_as: untrustedLine(display),
			version: line(version),
			description: line(plugin?.definition.description),
			state,
			reason: line(refusal?.reason),
		})),
	];
};
