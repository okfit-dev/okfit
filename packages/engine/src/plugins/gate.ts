import type { OkfitConfig } from "@okfit/core";
import { untrustedLine } from "../render/plainLine.js";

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
		: config.profiles?.allow_code === false
			? "[profiles] allow_code"
			: undefined;

/**
 * Whether plugins may run: `PluginScope.run`, and `PluginScope.because` when they may not.
 *
 * @public
 */
export type PluginRun = { readonly run: true } | { readonly run: false; readonly because: string };

/**
 * The one place that says whether the plugins a config declares may run. Declaring a plugin is trusting it, so there is no
 * grant, ownership or digest test, and no setting turns plugins on. They do not run when, in this order:
 *
 * 1. they are off for the whole project ({@link PluginGate.off});
 * 2. a declared checkout that holds the bundle is not `trusted = true`: every one must be, since the owner of an outer
 *    repository controls what lies inside it;
 * 3. the bundle lies in a nested repository that no declared checkout holds: naming a directory is not trusting its author.
 *
 * Otherwise they run. Pure; `because` is one clause that says why and what to do about it.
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
			because: `the checkout "${name}" is not trusted: set trusted = true on [checkouts.${name}] in the project's config to run its plugins`,
		};
	}
	if (within.length === 0 && nested !== undefined) {
		return {
			run: false,
			because: `the bundle lies in a nested git repository (${untrustedLine(nested)}) that no declared checkout holds: declare the repository under [checkouts] with trusted = true to run its plugins`,
		};
	}
	return { run: true };
};
