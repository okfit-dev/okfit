---
type: Module
title: Workspace
description: The monorepo root -- workspace layout, shared rules, and the build, lint, and release commands every package uses.
status: stable
resource: "../.."
x-okfit-kind: workspace
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: 7d2e874fbcf81883
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: ca94f0cafe129a4d
verified:
  - by: human:spencer
    at: 2026-12-03T07:39:15Z
  - by: human:spencer
    at: 2026-12-10T03:07:43Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Workspace

## Purpose

okfit's monorepo root holds the eight `@okfit` packages under `packages/*` (`core`, `sdk`, `profiles`, `engine`, `cli`, `mcp`, `lsp`, `plugin`) and the [pnpm plugin](pnpm-plugin.md), plus `plugin`, `vscode`, and `.repos/effect`: read-only vendored Effect v4 source that is never written to (`CLAUDE.md:16-27`). Each package has its own `CLAUDE.md` and `__test__/CLAUDE.md` (`CLAUDE.md:30`).

## Layout

- `packages/*` -- one directory per `@okfit` library (`core`, `sdk`, `profiles`, `engine`, `cli`, `mcp`, `lsp`, `plugin`).
- `plugin` -- the pluginfinity source of the okfit agent plugin (private
  workspace package `@okfit/ai-plugins`), built into Claude Code and GitHub
  Copilot plugins, tagged but never published to npm; see [AI
  Plugins](ai-plugins.md).
- `vscode` -- the `okfit` VS Code extension (`@okfit/vscode-extension`),
  tagged but never published to npm; see [VS Code
  Extension](vscode-extension.md).
- `.repos/effect` -- read-only vendored Effect v4 source.
- `scratchpad/` -- a ghost workspace member: a private typed-probe venue,
  never published, excluded from changesets, CI and coverage; see
  [scratchpad](scratchpad.md).
- `lib/scripts/` and `lib/test/` -- the test tiers' rules and builds
  (`test-tiers.ts`, `test-builds.ts`), the shard balance (`test-shards.ts`,
  `test-sequencer.ts`) and the e2e children's resolve hook
  (`built-siblings.mjs`, `e2e-siblings.mjs`); see [Tests run in
  tiers](../decisions/test-tiers.md).
- `tools/okf/style.ts` -- this repository's own [style rules](../glossary/style-rule.md), as a plugin named `house` that `.config/okfit.toml` declares. Its style `docs` extends okfit's `plain`, and `okf/` is held to it. The root `package.json` has `@okfit/sdk` as a dev dependency for this file. Its test is `packages/plugin/__test__/houseStyle.test.ts`.
- `layers.json` -- the intended package-dependency layering (`plugin` → `cli`/`mcp`/`lsp` → `engine` → `profiles` → `sdk` → `core`), checked against the real package manifest graph by `packages/plugin/__test__/e2e/workspaceLayering.e2e.test.ts` through `@effected/workspaces/testing`'s `WorkspaceLayering`/ `LayerPolicy` -- see [okfit's front ends build on @effected/{engine,cli,mcp} rather than hand-rolled equivalents](../decisions/effected-kit-adoption.md).

## Rules

- Effect v4 only, at the version pinned in `catalog:effected` (held to one minor); `node_modules`
  wins over `.repos/effect` on any disagreement between the two.
- `@okfit/core` has no opinions of its own and no Node-only imports; opinions
  about what a bundle should contain belong in `@okfit/profiles` or config.
- Tests live in `__test__/`, never in `src/`.
- Relative imports use `.js` extensions; built-ins use `node:`.
- Commits are conventional, DCO signed, and never made on `main`.

## Commands

- `pnpm build` -- `effected package build` per package via Turbo.
- `pnpm typecheck` -- `effect-tsgo tsc --noEmit` per package via Turbo: the
  Effect language service (`@effect/tsgo`) with the kit's rule profile,
  `@effected/plugin/tsconfig/effect.json`, extended after the kit preset; an
  Effect error fails it, a warning does not.
- `pnpm lint` -- Biome.
- `pnpm lint:md` -- okfit's `markdown/*` rules over every Markdown file (`lib/lint-md.mjs`), then markdownlint-cli2 over the changesets. It writes nothing; `pnpm lint:md:fix` applies the safe fixes.
  - The rules, their settings and the files outside `okf/` are in `.config/okfit.toml`: every rule is an error except the line length, the required headings and the proper names. So a finding in `okf/` also fails `pnpm okf:check`.
  - The script reports the Markdown findings only, since the rest is `okf:check`'s. It runs okfit from source, so it needs an install and no build, and it fails with a message where okfit is not installed or `okf/` is not checked out. It says how many files it linted, and fails when that is none in `okf/` or none outside it.
  - markdownlint-cli2 stays for `.changeset/*.md`, because the rules for changesets come from the changeset package as a markdownlint plugin. Its config stays at `lib/configs/.markdownlint-cli2.jsonc`, where `savvy` and the editor look for it.
  - The pre-commit hook does the same for the staged files, with fixes (`lib/configs/lint-staged.config.ts`). It hands okfit the staged files outside `okf/` as one glob, so okfit's own scope picks from them and a file that `pnpm lint:md` does not lint is left alone. A finding with no safe fix stops the commit.
  - The bot's `Markdown` check runs `pnpm lint:md` on a checkout that has `okf/`, after an install and no build.
- `pnpm test` -- Vitest across the monorepo: every test file, at full depth,
  after a whole-workspace `turbo run build`, which
  `vitest.setup.ts` runs as the global setup. `OKFIT_TEST_TIER` selects a
  narrower run and a narrower build (see [Tests run in
  tiers](../decisions/test-tiers.md)): `pnpm test:fast`, `pnpm test:e2e` and
  `pnpm test:release` and `pnpm test:okf` set it for a local run, and the CI
  scripts `ci:test`, `ci:test:e2e`, `ci:test:release` and `ci:okf` run the
  tier's build (`lib/scripts/test-builds.ts`) and then the tier, under `CI`.
  - `fast` (`ci:test`, the Savvy Web bot's three `Test` lanes, every pull
    request):
    every file but the e2e, release-only and okf files, at sample depth.
  - `e2e` (`ci:test:e2e`): every `*.e2e.test.{ts,tsx}` file but the
    release-only and okf ones. It runs on every pull request as the bot's
    three `E2E` lanes, one shard each. Both sharded tiers split their files by
    measured seconds, not by count: the table in `lib/scripts/test-shards.ts`,
    refreshed from a recent CI run's per-file times when the lanes grow uneven.
  - `release` (`ci:test:release`): the three
    `packed-install.e2e.test.ts` files (`packages/{plugin,cli,mcp}/__test__/e2e/`)
    and the depth-aware files at full depth. The `Release Tests` job in
    `.github/workflows/tier-tests.yml` runs only on the release pull request
    (`changeset-release/main`) and on dispatch, and reports as skipped on other
    pull requests; the bot does not run it yet. The packed-install suites need the whole-workspace build: they
    skip without it locally and fail under `CI`. In `CI` they require npm,
    pnpm and bun (`devEngines.runtime` names bun so `silk-runtime-action`
    installs it); locally they run whichever of npm, pnpm and bun are
    installed.
  - `okf` (`ci:okf`, after `okf:check`): the files that read this repository's
    own `okf/`, named in `OKF_TESTS`. `ci:okf` is the bot's OKF lane, the one
    lane that runs okfit's checks of `okf/`; the `Markdown` check runs the Markdown rules over it too.
  - `Build` is not a tier: the bot's `Build` lane runs `ci:build` on every pull
    request, which type-checks and builds every package. The tiers build only
    what their tests read, so this lane is what covers the rest.
  - `Shell Tests` is a lane of its own, beside `Build` with no build before it:
    it runs `test:bats`, without the one case that reads `okf/`.
  - The bot's lanes are dispatches of `.github/workflows/silk.yml` on `main`,
    planned from the recipe `npm-library@1` and reported as one summary check,
    `Savvy Web`; see [Tests run in tiers](../decisions/test-tiers.md).
  - The rules are in `lib/scripts/test-tiers.ts` and are pinned by
    `packages/plugin/__test__/testTiers.test.ts`; the builds are in
    `lib/scripts/test-builds.ts`, pinned by `testBuilds.test.ts` beside it.
    An unknown `OKFIT_TEST_TIER`, the empty string too, throws.
- `pnpm test:bats` -- BATS for the plugin's shell scripts, except the one case
  tagged `okf`, which reads `okf/`.
- `pnpm test:bats:okf` -- that case alone; it fails when the bundle or the
  okfit CLI is missing.
- `pnpm okf:check` -- the bundle gate (`lib/okf-check.mjs`): `okfit validate` over `okf/` (errors fail;
  warnings are reported only, as annotations) plus `okfit sync --dry-run`
  (fails when sync would write anything). Bundle content is gated here, not in
  the dogfood e2e suite, which is only a structural smoke check (#381).
- `pnpm ci:okf` -- every check of `okf/`: `okf:check`, the `okf` test tier,
  then `test:bats:okf`.
- `pnpm claude` -- Claude Code with the local plugin loaded.

Scope a single package's tests with `pnpm vitest run packages/core`
(`CLAUDE.md:55`).

## Build and release

`effected package build` (from `@effected/plugin`, configured per package
by `effected.toml` where a package needs more than the defaults) writes `dist/prod` and flips `private` in the built
manifest. There is no dev build and no link directory: a workspace link
resolves through `exports` to a sibling's `src/`, so `pnpm-workspace.yaml`
sets `nodeOptions: --import=tsx` and every source bin registers tsx itself
for a run outside pnpm (a git hook, an MCP loader). The e2e tests' spawned
bins are the exception: they load their `@okfit/*` siblings from the siblings'
builds through `lib/test/built-siblings.mjs`, with no tsx. A source `package.json` never sets
`"private": false"` directly. Changesets, with `@savvy-web/changelog`,
version everything. `plugin/` (`@okfit/ai-plugins`) is tagged but never published to
npm, and both built `plugin.json` versions are mirrored from its own `package.json`
(`CLAUDE.md:59-63`).
