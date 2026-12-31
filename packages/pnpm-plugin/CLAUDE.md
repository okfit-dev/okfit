# @okfit/pnpm-plugin-okfit

A published pnpm **config dependency** (not a library): it serves `catalog:okfit` and its `catalog:okfit:peers` twin to consuming workspaces, so a consumer writes `"@okfit/plugin": "catalog:okfit"` and the version moves with the plugin. Same pattern as `@savvy-web/pnpm-plugin-silk` and `@vitest-agent/pnpm-plugin-vitest-agent`. Load the `rolldown-pnpm-config` skill before touching any of it. Bundle concept: `tooling:modules/pnpm-plugin`.

## Layout

- `lib/configs/pnpm-config.plugin.ts`: the `PnpmConfigPlugin(...)` call. **The catalog literal must stay inline at the call site**: the `rolldown-pnpm-config` CLI finds and rewrites it by statically walking that argument.
- `src/pnpmfile.ts` (shipped as the loose `pnpmfile.mjs`) re-exports the generated hooks; `src/index.ts` exports the declared catalogs. Both import `rolldown-pnpm-config/virtual/*`, which `bundleNodeModules = true` inlines: pnpm installs a config dependency without its dependencies, so nothing is declared as a dependency.
- The config's `sync` block drives `rolldown-pnpm-config sync`: catalog `okfit`, members `@okfit/*`, commit scope `pnpm-plugin-okfit`, no breaking-floor pass. This package's `catalog:sync` / `catalog:check` scripts run it, and the root aliases filter to them.
- `sync --local` is the push-time gate in `.husky/pre-push`, run after it builds this package: membership only (there are no npm catalogs). Call it directly: `pnpm catalog:check --local` becomes `sync --check --local`, a usage error (exit 64).
- The Silk App's release run calls the root `catalog:sync`, then `ci:version`, so the synced catalog lands in the release commit, never as a commit on `main`.

## Rules

- **This package is absent from its own catalog, and must stay absent.** Catalogue it and every rewrite bumps it, which invalidates the catalog: a release loop with no termination condition.
- `@okfit/ai-plugins` and `@okfit/vscode-extension` are not members: membership counts `publishConfig.access === "public"`, never `private === false`.
- Every `okfit` entry is `{ dependency: "^X.Y.Z", peer: { value: "^X.Y.0", strategy: "lock-minor" }, source: "workspace" }`. Never hand-edit a version or `.changeset/catalog-sync.md`; run `pnpm catalog:sync`.
- `minimumReleaseAgeExclude` serves `@okfit/*` only. Lists union across plugins and a consumer cannot subtract an entry, so **never serve a third-party name there**.
- **User-run only**: `pnpm pnpm:up` and `pnpm pnpm:export`. Agents may run `pnpm pnpm:preview`, `pnpm catalog:check` and `pnpm catalog:sync`.
- No tests of its own: membership and the served catalogs are the `rolldown-pnpm-config` CLI's contract, gated by `sync --local` and `sync --check`.
