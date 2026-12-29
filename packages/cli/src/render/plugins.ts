import { DistributionField } from "@effected/kit";
import type { PluginInstallRow } from "@okfit/engine";
import { ENGINE_VERSION } from "@okfit/engine";
import { Schema } from "effect";
import { oneLine } from "./text.js";

/**
 * `okfit plugins install --format json`, schema 1. The exit code is decided here and nowhere else: `1` when any plugin
 * `failed`, as `bundles mount` gives for a checkout that failed while the others went on, else `0`. A `skipped` one is no
 * failure: its config's plugins may not run, so nothing is missing.
 *
 * @internal
 */
export const PluginsInstallEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	command: Schema.Literal("plugins install"),
	project_root: Schema.String,
	plugins: Schema.Array(
		Schema.Struct({
			name: Schema.String,
			package: Schema.String,
			version: Schema.optionalKey(Schema.String),
			bundle: Schema.optionalKey(Schema.String),
			state: Schema.Literals(["installed", "present", "node_modules", "skipped", "failed"]),
			reason: Schema.optionalKey(Schema.String),
		}),
	),
	/** The plugins that were named and are a file of their repository: there is nothing to download. Absent for none. */
	files: Schema.optionalKey(Schema.Array(Schema.String)),
	exit_code: Schema.Literals([0, 1]),
});
/** @internal */
export type PluginsInstallEnvelope = typeof PluginsInstallEnvelope.Type;

/**
 * The envelope of one run. `names` are the plugins that were asked for; the engine refuses one no config declares, so a name
 * with no row is a plugin that is a file.
 *
 * @internal
 */
export const pluginsInstallEnvelope = (input: {
	readonly okfitVersion: string;
	readonly distribution?: PluginsInstallEnvelope["distribution"] | undefined;
	readonly projectRoot: string;
	readonly rows: ReadonlyArray<PluginInstallRow>;
	readonly names: ReadonlyArray<string>;
}): PluginsInstallEnvelope => {
	const files = [...new Set(input.names)].filter((name) => !input.rows.some((row) => row.name === name));
	return {
		schema: 1,
		okfit_version: input.okfitVersion,
		engine_version: ENGINE_VERSION,
		distribution: input.distribution ?? null,
		command: "plugins install",
		project_root: input.projectRoot,
		plugins: input.rows,
		...(files.length === 0 ? {} : { files }),
		exit_code: input.rows.some(({ state }) => state === "failed") ? 1 : 0,
	};
};

/** The widest state word, so that the names start in one column. */
const STATE_WIDTH = "node_modules".length;

/**
 * What a person reads: one line per plugin, then one for each that was named and is a file.
 *
 * @internal
 */
export const humanPluginsInstall = ({ plugins, files = [] }: PluginsInstallEnvelope): ReadonlyArray<string> => {
	if (plugins.length === 0 && files.length === 0) {
		return ["no config declares an npm package as a plugin, so there is nothing to download"];
	}
	const several = new Set(plugins.map(({ bundle }) => bundle)).size > 1;
	const width = Math.max(...plugins.map(({ name }) => name.length));
	return [
		...plugins.map(({ name, package: from, version, bundle, state, reason }) =>
			oneLine(
				[
					`${state.padEnd(STATE_WIDTH)}  ${name.padEnd(width)}  ${from}`,
					version === undefined ? "" : ` ${version}`,
					several && bundle !== undefined ? ` (bundle ${bundle})` : "",
					reason === undefined ? "" : `: ${reason}`,
				].join(""),
			),
		),
		...files.map((name) =>
			oneLine(`${name} is a file of its repository, not a package, so there is nothing to download`),
		),
	];
};
