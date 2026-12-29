import { Result, Schema, SemVer } from "effect";
import { nameIsVisible } from "./internal/hiddenNames.js";
import { shown, unsafePathProblem } from "./internal/unsafeText.js";
import { reservedNamespaceReason } from "./Namespace.js";
import { Reference } from "./Reference.js";

/** The shape of a plugin's name, reserved names included: a built-in plugin may take one no other may. */
export const PluginNameShape = Schema.String.annotate({
	title: "Plugin name",
	description:
		"The plugin's own name, which is also the namespace of its codes, checks, styles and profiles: a lower-case letter, then lower-case letters, digits or hyphens, two to 32 characters in all.",
	examples: ["recipes", "house-rules"],
}).check(Schema.isPattern(Reference.NAME_PATTERN));

/** The name of a plugin that is not built in: a {@link PluginNameShape} that okfit does not hold for itself. */
export const PluginName = PluginNameShape.check(
	Schema.makeFilter((name: string) => reservedNamespaceReason(name) ?? true),
);

/** An npm package's name, with or without a scope. Neither part may start with a dot, so no name is a path. */
const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/u;

/** The files okfit imports as a plugin: the module extensions Node loads with no build step. */
const MODULE_PATTERN = /\.(?:ts|mts|js|mjs)$/u;

/** Why `value` is no registry to download from, or `undefined`. It never quotes the value, which may hold a password. */
const registryProblem = (value: string): string | undefined => {
	const url = URL.parse(value);
	if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) {
		return "Expected the registry's http or https URL";
	}
	if (url.username !== "" || url.password !== "") {
		return "Expected a registry URL with no user name or password: credentials belong in the user's own .npmrc";
	}
	// A package's own path is written after the registry's, so neither has a place in it, and a query may hold a token.
	return /[?#]/u.test(value) ? "Expected a registry URL with no query and no fragment (no `?` and no `#`)" : undefined;
};

const names = (what: string, example: string) =>
	Schema.Array(Schema.String).annotate({
		title: `The plugin's ${what}`,
		description: `The ${what} to take from this plugin beside the ones the bundle's profile brings. Absent: none of them, unless the profile is this plugin's.`,
		examples: [[example]],
	});

/**
 * One `[plugins.<name>]` table: where the plugin's module is, and what the bundle takes from it beside its profile.
 *
 * @public
 */
export const PluginDeclaration = Schema.Struct({
	package: Schema.optionalKey(
		Schema.String.annotate({
			title: "Plugin package",
			description: "The npm package that holds the plugin. Set this or `path`.",
			examples: ["@okfit/recipes"],
		}).check(Schema.isPattern(PACKAGE_NAME_PATTERN, { message: "Expected the name of an npm package" })),
	),
	version: Schema.optionalKey(
		Schema.String.annotate({
			title: "Plugin version",
			description:
				"The exact version of the package, such as 1.2.0. Version ranges are not supported yet. It may be left out when the package is in node_modules, where the project's own lockfile fixes it.",
			examples: ["1.2.0"],
		}).check(
			Schema.makeFilter(
				(value: string) =>
					Result.isSuccess(SemVer.parse(value)) ||
					`Expected an exact version such as "1.2.0", got ${shown(value)}: version ranges and tags are not supported yet`,
			),
		),
	),
	registry: Schema.optionalKey(
		Schema.String.annotate({
			title: "Plugin registry",
			description:
				"The registry to download the package from, when it is not the one npm's own settings give. It holds no credentials: they come from the user's own npm settings.",
			examples: ["https://npm.example.com/"],
		}).check(Schema.makeFilter((value: string) => registryProblem(value) ?? true)),
	),
	path: Schema.optionalKey(
		Schema.String.annotate({
			title: "Plugin path",
			description:
				"The plugin's module, a .ts, .mts, .js or .mjs file, relative to the project root and inside the repository. Set this or `package`.",
			examples: ["tools/house-rules.ts"],
		})
			.check(Schema.isPattern(MODULE_PATTERN, { message: "Expected a .ts, .mts, .js or .mjs file" }))
			.check(
				Schema.makeFilter(
					(value: string) =>
						!/^(?:[/\\]|[A-Za-z]:)/u.test(value) ||
						`Expected a path relative to the project root, got ${shown(value)}, which is absolute`,
				),
			)
			.check(nameIsVisible("plugin path", unsafePathProblem)),
	),
	types: Schema.optionalKey(names("types", "Recipe")),
	tags: Schema.optionalKey(names("tags", "vegan")),
})
	.annotate({ title: "Plugin", description: "One `[plugins.<name>]` table: set exactly one of `package` and `path`." })
	.check(
		Schema.makeFilter((declaration) => {
			if ((declaration.package === undefined) === (declaration.path === undefined)) {
				return "a plugin has exactly one of `package` and `path`";
			}
			if (declaration.path === undefined) return true;
			return (["version", "registry"] as const)
				.filter((key) => declaration[key] !== undefined)
				.map((key) => ({ path: [key], issue: `\`${key}\` is for a \`package\`; a plugin with a \`path\` has none` }));
		}),
	);

/**
 * The type of a {@link (PluginDeclaration:variable)}.
 *
 * @public
 */
export type PluginDeclaration = typeof PluginDeclaration.Type;

/** `[plugins]`: every declared plugin by its own name. */
export const PluginTables = Schema.Record(Schema.String, PluginDeclaration)
	.check(Schema.isPropertyNames(PluginName))
	.annotate({
		title: "Plugins",
		description:
			"The plugins this bundle loads, keyed by each plugin's own name. A plugin is a module: declaring one says that you trust it, and okfit then runs its code with your permissions. A later config layer that declares a plugin replaces the whole table of an earlier one.",
	});
