/**
 * The glob for an okfit config file at any depth, shared by the extension
 * manifest's `activationEvents` (`package.json`) and the language client's
 * file-system watcher (`client.ts`) -- `__test__/manifest.test.ts` pins the
 * manifest's copy to this one so the two can never drift apart silently.
 */
export const CONFIG_GLOB = "**/{.okfit.toml,okfit.toml,.config/okfit.toml}";

/**
 * The git-ignored local override beside each config file (`okfit.local.toml` and its two siblings). The language
 * server reloads on a change to one, so the client's watcher forwards it; it is not an activation event, since a
 * project with only a local file has no config to activate on.
 */
export const LOCAL_CONFIG_GLOB = "**/{.okfit.local.toml,okfit.local.toml,.config/okfit.local.toml}";

/**
 * The Betterleaks config beside each config file. The language server scans by it, so a change to one checks every open
 * bundle again. Not an activation event: it says nothing of a bundle.
 */
export const SECRETS_CONFIG_GLOB = "**/{betterleaks.toml,.config/betterleaks.toml}";

/**
 * The documents the language client serves and the profile-code grant action is offered on: markdown files and the okfit
 * config files, on disk. Shared so the two cannot disagree about where a diagnostic can appear.
 */
export const DOCUMENT_SELECTOR = [
	{ scheme: "file", language: "markdown" },
	{ scheme: "file", pattern: CONFIG_GLOB },
] as const;
