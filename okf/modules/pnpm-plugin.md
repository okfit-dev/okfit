---
type: Module
title: pnpm Plugin
description: The @okfit/pnpm-plugin-okfit config dependency, serving catalog:okfit and catalog:okfit:peers so a consumer pins every okfit package through one plugin version.
status: draft
resource: ../../packages/pnpm-plugin
x-okfit-kind: config-dependency
tags:
  - deps
  - release
generated:
  by: okfit/claude-code
  at: 2026-12-24T00:31:17Z
x-okfit-integrity:
  generated:
    body: 7ad7f7f82caac7e5
---

# pnpm Plugin

## Purpose

`@okfit/pnpm-plugin-okfit` is a pnpm config dependency built with
`rolldown-pnpm-config`. Its build emits a self-contained `pnpmfile.mjs` whose
`updateConfig` hook serves two catalogs to the consuming workspace:

- `okfit` -- every publishable `@okfit/*` package at `^X.Y.Z`, for
  dependencies (`"@okfit/plugin": "catalog:okfit"` in a root `package.json`).
- `okfit:peers` -- the same packages floored to `^X.Y.0` (`lock-minor`), for
  peer dependencies.

It also serves `minimumReleaseAgeExclude: ["@okfit/*"]`, so a fresh okfit
release resolves the day it ships. Only family names go there: the list
unions across plugins and a consumer cannot subtract an entry.

The catalog carries versions only today; the plugin is the place for any
later okfit-specific pnpm settings or overrides a consumer should get.

It follows the same pattern as `@savvy-web/pnpm-plugin-silk` and
`@vitest-agent/pnpm-plugin-vitest-agent`.

## Layout

- `lib/configs/pnpm-config.plugin.ts` -- the `PnpmConfigPlugin({...})` call.
  The catalog literal stays inline: the CLI reads and rewrites it statically.
- `src/pnpmfile.ts` -- re-exports the generated hooks; shipped as the loose
  `pnpmfile.mjs` (`effected.toml` `[package.build.looseFiles]`).
- `src/index.ts` -- the declared catalogs as a `ReadonlyMap`, for programmatic
  reads.
- `effected.toml` sets `bundleNodeModules = true`: pnpm installs a config
  dependency without its dependencies.

## Catalog sync

The config's `sync` block owns the `okfit` catalog: members are every
`@okfit/*` workspace package with `publishConfig.access: "public"`, which
leaves out `@okfit/ai-plugins` and `@okfit/vscode-extension`. The plugin
package itself is never a member; cataloguing it would make every catalog
rewrite bump it, an endless release loop.

- `pnpm catalog:sync` / `pnpm catalog:check` (root aliases) move or check the
  entries against the next release versions the pending changesets imply.
- `.husky/pre-push` builds the plugin and runs `sync --local`: membership
  only, offline.
- The catalog sync lands in the release commit, never as a commit on `main`.

The savvy-web Silk App makes the release pull request. On each push to `main`
that holds changesets, its Release run does `pnpm run catalog:sync`, then
`pnpm run ci:version` (`savvy changeset version`), and uploads the files that
changed. The App commits them as one signed commit on `changeset-release/main`
and opens or updates the pull request. Besides deleting changesets, a release
may change only `package.json`, `CHANGELOG.md`, this package's
`lib/configs/pnpm-config.plugin.ts` and the two built `plugin.json` files;
any other change refuses the release. Publishing after the merge is not built
yet.

`pnpm pnpm:up` and `pnpm pnpm:export` are user-run only.
