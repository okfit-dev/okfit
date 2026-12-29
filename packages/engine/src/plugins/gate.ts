import type { OkfitConfig, PluginDeclaration } from "@okfit/core";
import { Struct } from "effect";
import { untrustedLine } from "../render/plainLine.js";
import type { PluginScope } from "./resolver.js";

/**
 * What decides whether the plugins of one config may run, all of it said by the machine and the consumer's project and none
 * of it by the bundle's own repository, but for a refusal.
 *
 * @public
 */
export interface PluginGate {
	/**
	 * Why no plugin runs whatever the bundle is, as a clause: the host holds code (`HostRestriction`), a config layer says
	 * `load_plugins = false` or `[profiles] allow_code = false`, or no project's config governs the run. The first that
	 * holds; `undefined` for none.
	 */
	readonly off: string | undefined;
	/** The declared checkouts that hold the bundle, outermost first; none for the project's own config. */
	readonly within: ReadonlyArray<string>;
	/** The checkouts the project's config trusts (`ResolvedProjectConfig.trustedCheckouts`). */
	readonly trusted: ReadonlyArray<string>;
	/** The name of the nested repository that holds the bundle and that no declared checkout does; `undefined` for none. */
	readonly nested: string | undefined;
}

/** The key by which a config keeps plugins off, `undefined` when it does not. @internal */
export const refusingKey = (config: OkfitConfig): string | undefined =>
	config.load_plugins === false
		? "load_plugins"
		: config.replaced?.allow_code === false
			? "[profiles] allow_code"
			: undefined;

/**
 * Whether plugins may run, and why when they may not, as one clause. `remedy` is what to do about it: only another
 * repository's config has one, whose plugins the project may still share (`pluginRequestFor`).
 *
 * @public
 */
export type PluginRun =
	{ readonly run: true } | { readonly run: false; readonly because: string; readonly remedy?: string | undefined };

/**
 * The one place that says whether the plugins a config declares may run. Declaring a plugin is trusting it, and no setting
 * turns plugins on. They do not run when, in this order:
 *
 * 1. they are off for the whole project ({@link PluginGate.off});
 * 2. a declared checkout that holds the bundle is not `trusted = true`: every one must be, since the owner of an outer
 *    repository controls what lies inside it;
 * 3. the bundle lies in a nested repository that no declared checkout holds: naming a directory is not trusting its author.
 *
 * Otherwise they run. Pure.
 *
 * @public
 */
export const pluginRun = ({ off, within, trusted, nested }: PluginGate): PluginRun => {
	if (off !== undefined) return { run: false, because: off };
	const untrusted = within.find((name) => !trusted.includes(name));
	if (untrusted !== undefined) {
		const name = untrustedLine(untrusted);
		return {
			run: false,
			because: `the checkout "${name}" is not trusted`,
			remedy: `set trusted = true on [checkouts.${name}] in the project's config`,
		};
	}
	if (within.length === 0 && nested !== undefined) {
		return {
			run: false,
			because: `the bundle lies in a nested git repository (${untrustedLine(nested)}) that no declared checkout holds`,
			remedy: "declare the repository under [checkouts] with trusted = true",
		};
	}
	return { run: true };
};

/** The plugins the project's own config declares, and where they are resolved from. @internal */
export interface ProjectPlugins {
	readonly declared: Readonly<Record<string, PluginDeclaration>>;
	readonly scope: PluginScope;
}

/** One plugin as it is asked for: by which declaration, and from where. @internal */
export interface PluginRequest {
	readonly declaration: PluginDeclaration;
	readonly scope: PluginScope;
}

/**
 * How one plugin that a mounted bundle's config declares is asked for. `scope` is that of the bundle's own config. When
 * it may not run there because the repository is not trusted, and the project declares a plugin of the same name, package and
 * version, the project's copy is the one used: its scope and its declaration are the answer, the registry or the lack of one
 * included, and nothing of the other repository says where the code is from. The `types` and `tags` the bundle lists stay its
 * own. A plugin given by `path` is a file of the other repository, so it is never shared.
 *
 * @internal
 */
export const pluginRequestFor = (
	name: string,
	declaration: PluginDeclaration,
	scope: PluginScope & { readonly remedy?: string | undefined },
	project: ProjectPlugins,
): PluginRequest => {
	if (scope.run || scope.remedy === undefined) return { declaration, scope };
	const { path, package: packageName = "", version, types, tags } = declaration;
	const because = (remedies: string): PluginRequest => ({
		declaration,
		scope: { ...scope, because: `${scope.because}: ${remedies}` },
	});
	if (path !== undefined) return because(`${scope.remedy} to run it`);
	const own = Object.hasOwn(project.declared, name) ? project.declared[name] : undefined;
	if (own !== undefined && own.path === undefined && own.package === packageName && own.version === version) {
		return {
			declaration: {
				...Struct.omit(own, ["types", "tags"]),
				...(types === undefined ? {} : { types }),
				...(tags === undefined ? {} : { tags }),
			},
			scope: project.scope,
		};
	}
	const same = `package = "${packageName}"${version === undefined ? " and no version" : ` and version = "${version}"`}`;
	return because(`declare it in the project's config, [plugins.${name}] with ${same}, or ${scope.remedy}`);
};
