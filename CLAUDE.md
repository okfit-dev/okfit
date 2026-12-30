# CLAUDE.md

Guidance for Claude Code in the okfit repository.

## What this is

okfit is Node.js tooling for the
[Open Knowledge Format (OKF)](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md)
v0.3 (and still reads v0.2 bundles), published under the `@okfit` npm scope. Full purpose, boundaries,
and non-goals: `okf/project.md`.

The design spec lives locally (gitignored) at
`docs/superpowers/specs/2026-09-04-okfit-monorepo-design.md`.

## Where things live

This repository dogfoods its own OKF bundle at `okf/`. Start at
`okf/index.md` for the full map; by area:

- **The workspace root and every package** --
  `okf/modules/*.md` (`workspace`, `core`, `sdk`, `profiles`, `engine`, `cli`,
  `mcp`, `lsp`, `plugin`, `pnpm-plugin`, `ai-plugins`, `vscode-extension`).
- **The agent plugin** (one pluginfinity source built into Claude Code and
  GitHub Copilot plugins; changesets package `@okfit/ai-plugins`) --
  `plugin/CLAUDE.md`, `okf/modules/ai-plugins.md`. Never edit `plugin/builds/`; run `pnpm plugin:build`.
- **okfit plugins and profiles** (the modules a project declares in `okfit.toml`; not the agent plugin) --
  `okf/glossary/plugin.md`, `okf/glossary/profile.md`, `okf/interfaces/plugin-contract.md`,
  `okf/decisions/declared-plugins.md`.
- **The VS Code extension** -- `vscode/CLAUDE.md`,
  `okf/modules/vscode-extension.md`,
  `okf/runbooks/publish-vscode-extension.md`.
- **Several bundles, mounted bundles and references between them** (the bundle
  set, the local config file, `--bundle`, named references, access) --
  `okf/roadmaps/multi-bundle-sets.md` for the state of the epic and the
  Decisions it links; terms in `okf/glossary/bundle-set.md`; what a CLI command
  does over several bundles in `okf/decisions/cli-acts-on-every-writable-bundle.md`.
- **Durable architectural choices** (why something is built the way it
  is, not just what it does) -- `okf/decisions/*.md`.
- **Documentation surfaces and published pages** (where each kind of docs
  lives, how it is written, and which pages are rendered from the bundle) --
  `okf/surfaces/*.md`, `okf/publications/*.md`.
- **This repository's own writing rules** (the style `house/docs` that `okf/` is held to) -- `tools/okf/style.ts`; look one up with `pnpm exec okfit style <rule>` or `--word <text>`.
- **Rules contributors and agents must follow** -- `okf/conventions/*.md`.
  The bullets below are the ones a session needs immediately; full
  rationale and citations live in the bundle.
- **Contracts other code depends on** (the CLI, the config schema, the
  plugin's hooks, the MCP stub) -- `okf/interfaces/*.md`.
- **External material this repo must cite reliably** --
  `okf/references/okf-spec.md`.
- **The typed probe workspace** (a ghost workspace: real to the tooling,
  excluded from release/CI/coverage) -- `scratchpad/CLAUDE.md`,
  `okf/modules/scratchpad.md`, `okf/glossary/ghost-workspace.md`.

Each package has its own `CLAUDE.md` and `__test__/CLAUDE.md`.

## Rules

- Effect v4 only, at the version in `catalog:effected`. Consult
  `.repos/effect/packages/effect/src` for what v4 exports; `node_modules`
  wins on disagreement. `.repos/effect` is read-only vendored source;
  never write under `.repos/`.
- `@okfit/core` has no opinions and no Node-only imports. Opinions go in
  `@okfit/profiles` or config.
- Tests live in `__test__/`, never in `src/`.
- Relative imports use `.js` extensions; built-ins use `node:`.
- Commits are conventional, DCO signed, and never on `main`.

## Commands

```bash
pnpm build        # effected package build per package via Turbo
pnpm typecheck    # effect-tsgo tsc --noEmit per package via Turbo
pnpm lint         # Biome
pnpm lint:md      # okfit over every Markdown file (.config/okfit.toml), markdownlint-cli2 over .changeset/ only
pnpm test         # Vitest across the monorepo: every file, full depth, whole-workspace build first
pnpm test:fast    # OKFIT_TEST_TIER=fast: all but e2e, release-only and okf files, sample depth (ci:test)
pnpm test:e2e     # OKFIT_TEST_TIER=e2e: the *.e2e.test.ts files that spawn built bins (ci:test:e2e)
pnpm test:release # OKFIT_TEST_TIER=release: packed-install tests, full-depth fuzz (ci:test:release)
pnpm test:okf     # OKFIT_TEST_TIER=okf: the test files that read this repository's own okf/ bundle
pnpm ci:okf       # every check of okf/: okf:check, the okf tier, then test:bats:okf (the bot's OKF lane)
pnpm test:bats    # BATS for plugin shell scripts, except the one test that reads okf/ (test:bats:okf)
pnpm claude       # Claude Code with the local plugin loaded
pnpm vscode:install  # build, package, reinstall the extension locally
```

A test that reads this repository's own `okf/` goes in a file of its own, named in
`OKF_TESTS` (`lib/scripts/test-tiers.ts`): the other CI lanes run with `okf/` removed.

Run one package's tests with `pnpm vitest run packages/core`. The tiers, the
rules for adding a test file and the e2e children's built siblings are in
`okf/decisions/test-tiers.md`. The
`okfit` CLI's own commands (`validate`, `init`, `context`, `verify`,
`sync`) are documented in `okf/interfaces/cli-commands.md`.

## Build and release

Never set `"private": false` in a source `package.json`; no changesets until
Spencer calls the initial release. Mechanics (the dual build, versioning,
`@okfit/ai-plugins`' tag-only publish): the workspace module, under
`okf/modules/*.md`.
