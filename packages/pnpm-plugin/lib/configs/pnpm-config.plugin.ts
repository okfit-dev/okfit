import { PnpmConfigPlugin } from "rolldown-pnpm-config";

// The annotation names the return type, which inference would have to reach through rolldown, not a dependency here.
const plugin: ReturnType<typeof PnpmConfigPlugin> = PnpmConfigPlugin({
	name: "@okfit/pnpm-plugin-okfit",
	catalogs: {
		/**
		 * The family catalog: every publishable `@okfit/*` package at its next release version,
		 * consumed as `catalog:okfit` (dependencies) and `catalog:okfit:peers` (peers). The root
		 * `pnpm catalog:sync` keeps it current; never edit a version by hand.
		 *
		 * `@okfit/pnpm-plugin-okfit` is deliberately ABSENT and must stay absent. It is the package
		 * this catalog ships inside: catalogue it, and every catalog rewrite bumps the plugin, which
		 * invalidates the catalog, which writes another changeset — an infinite release loop. The
		 * omission is the termination condition, not an oversight.
		 *
		 * `@okfit/ai-plugins` and `@okfit/vscode-extension` are absent because they are not npm
		 * packages (no `publishConfig.access: "public"`): one ships through plugin marketplaces,
		 * the other through the VS Code Marketplace.
		 */
		okfit: {
			packages: {
				"@okfit/cli": {
					dependency: "^0.29.0",
					peer: { value: "^0.29.0", strategy: "lock-minor" },
					source: "workspace",
				},
				"@okfit/core": {
					dependency: "^0.25.0",
					peer: { value: "^0.25.0", strategy: "lock-minor" },
					source: "workspace",
				},
				"@okfit/engine": {
					dependency: "^0.36.0",
					peer: { value: "^0.36.0", strategy: "lock-minor" },
					source: "workspace",
				},
				"@okfit/lsp": {
					dependency: "^0.18.0",
					peer: { value: "^0.18.0", strategy: "lock-minor" },
					source: "workspace",
				},
				"@okfit/mcp": {
					dependency: "^0.24.0",
					peer: { value: "^0.24.0", strategy: "lock-minor" },
					source: "workspace",
				},
				"@okfit/plugin": {
					dependency: "^0.6.22",
					peer: { value: "^0.6.0", strategy: "lock-minor" },
					source: "workspace",
				},
				"@okfit/profiles": {
					dependency: "^0.21.0",
					peer: { value: "^0.21.0", strategy: "lock-minor" },
					source: "workspace",
				},
				"@okfit/sdk": {
					dependency: "^0.1.0",
					peer: { value: "^0.1.0", strategy: "lock-minor" },
					source: "workspace",
				},
			},
		},
	},
	// The family's own releases install the day they ship: the catalog sync and the release that
	// carries it assume a fresh `@okfit/*` version resolves at once. ONLY the family is served:
	// lists union across plugins and a consumer cannot subtract an entry, so serving a third-party
	// name here would switch off every consumer's quarantine for it.
	minimumReleaseAgeExclude: ["@okfit/*"],
	// What `rolldown-pnpm-config sync` owns: the `okfit` catalog, kept at every publishable
	// `@okfit/*` package's next release version. The plugin package itself is always left out,
	// which is what lets the release loop terminate. No breaking-floor pass yet. There are no
	// npm catalogs, so `--local` checks membership only.
	sync: {
		catalog: "okfit",
		members: { scope: "@okfit/*" },
		commit: { scope: "pnpm-plugin-okfit" },
	},
});

export default plugin;
