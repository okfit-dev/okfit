import type { OkfitConfig } from "@okfit/core";

/**
 * What the project that mounts a bundle says of the secrets in it. A secret there reaches the project's own context whatever
 * the bundle's config allows, so for `secret-detected` alone the project's rules and level hold over the bundle's.
 *
 * @public
 */
export interface SecretsPolicy {
	/** The mounting project's root, whose Betterleaks config always scans the bundle. */
	readonly projectRoot: string;
	/** The mounting project's config, which gives the level. */
	readonly config: OkfitConfig;
	/**
	 * Whose the bundle is. `own`: the project's own repository holds it, so its config governs it as it does every other
	 * code. `trusted` and `untrusted`: another repository does, and every declared checkout it sits in is trusted, or one is
	 * not. An untrusted bundle's Betterleaks config is never opened: it can name other files to read.
	 */
	readonly standing: "own" | "trusted" | "untrusted";
}
