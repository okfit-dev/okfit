import { uniqueKey } from "./profileReload.js";

/** What {@link pluginModule} writes beside the plugin's name. */
export interface PluginModuleOptions {
	/** The key on `globalThis` the module counts its evaluations under. */
	readonly key?: string;
	/** The concept type the plugin defines, which its check reports every concept of. */
	readonly type?: string;
	readonly level?: string;
	/** More text inside the definition. */
	readonly extra?: string;
}

/**
 * The text of a plugin's module: one type, one tag, one style, one code, a check that reports each concept of that type, and
 * the profile `home`, which brings all of it.
 */
export const pluginModule = (
	name: string,
	{ key = uniqueKey(), type = "Recipe", level = "warn", extra = "" }: PluginModuleOptions = {},
): string => `globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;
export default {
	contract: 1,
	name: ${JSON.stringify(name)},
	types: { ${type}: { description: "A ${type} of ${name}." } },
	tags: { "${name}-tag": { description: "A tag of ${name}." } },
	styles: { plain: { rules: { "sentence-length": { max_words: 5 } } } },
	codes: { found: { description: "One was found.", default: "${level}" } },
	profiles: { home: { description: "Everything of ${name}.", lint: { status_missing: "off" } } },
	checks: (okfit) => [
		okfit.Check.make({
			id: "${name}/find",
			codes: ["${name}/found"],
			source: "profile",
			scope: "document",
			status: "implemented",
			kind: "memoized",
			reads: { document: okfit.Facts.Document },
			run: ({ values: { document } }) =>
				okfit.Effect.succeed(
					document.concept !== undefined && document.concept.frontmatter.type === "${type}"
						? [okfit.Diagnostic.make({ file: document.concept.path, code: "${name}/found", severity: "error", message: "${name} found one" })]
						: [],
				),
		}),
	],
	${extra}
};
`;

/** A concept of the type `type`, `stable`, with one short paragraph. */
export const conceptText = (type: string, body = "One line."): string =>
	`---\ntype: ${type}\ntitle: A ${type}\ndescription: One.\nstatus: stable\n---\n\n# A ${type}\n\n${body}\n`;

/** The files of the installed package `name`, whose entry is `module`. */
export const installedPlugin = (name: string, module: string, version = "1.2.0"): Readonly<Record<string, string>> => ({
	[`node_modules/${name}/package.json`]: JSON.stringify({ name, version, type: "module", exports: "./index.js" }),
	[`node_modules/${name}/index.js`]: module,
});
