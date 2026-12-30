# CLAUDE.md

Guidance for Claude Code in the okfit repository.

## What this is

okfit is Node.js tooling for the
[Open Knowledge Format (OKF)](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md)
v0.3 (and still reads v0.2 bundles), published under the `@okfit` npm scope. Full purpose, boundaries,
and non-goals: `tooling:project`.

The design spec lives locally (gitignored) at
`docs/superpowers/specs/2026-09-04-okfit-monorepo-design.md`.

## Where things live

The pages about this repository are the bundle `tooling` of `okfit-dev/okf`, which every okfit repository mounts, with a bundle for each of the others (`website`, `marketplace`). They are the submodule `okf/`, at the commit that this repository was written against. After `pnpm install`, and after a pull, get them with `pnpm exec okfit bundles mount`. `pnpm exec okfit bundles update` moves the submodule to the newest pages and stages that, for you to commit.

- `tooling:<id>` here and in code comments is the page `okf/bundles/tooling/<id>.md`. Open the file to read it. `pnpm exec okfit query get <id> --bundle tooling` gives its metadata and links.
- A page goes in the bundle of the repository whose work would make it wrong. What affects several repositories goes in `tooling`. What the page types or okfit could do better goes in `tooling:roadmaps/improvements-from-daily-use`. `pnpm exec okfit context --bundle tooling` lists the types a page can have; the type decides the folder.
- Edit a page in `okf/` and send it with `pnpm exec okfit bundles submit shared --topic <topic> --title "<title>"`, which sends every edit there. When the page describes a code change, wait until that change has merged. Never commit inside `okf/` by hand.

Start at `okf/bundles/tooling/index.md` for the full map; by area:

- **The workspace root and every package** --
  `tooling:modules/*` (`workspace`, `core`, `sdk`, `profiles`, `engine`, `cli`,
  `mcp`, `lsp`, `plugin`, `pnpm-plugin`, `ai-plugins`, `vscode-extension`).
- **The agent plugin** (one pluginfinity source built into Claude Code and
  GitHub Copilot plugins; changesets package `@okfit/ai-plugins`) --
  `plugin/CLAUDE.md`, `tooling:modules/ai-plugins`. Never edit `plugin/builds/`; run `pnpm plugin:build`.
- **okfit plugins and profiles** (the modules a project declares in `okfit.toml`; not the agent plugin) --
  `tooling:glossary/plugin`, `tooling:glossary/profile`, `tooling:interfaces/plugin-contract`,
  `tooling:decisions/declared-plugins`.
- **The VS Code extension** -- `vscode/CLAUDE.md`,
  `tooling:modules/vscode-extension`,
  `tooling:runbooks/publish-vscode-extension`.
- **Several bundles, mounted bundles and references between them** (the bundle
  set, the local config file, `--bundle`, named references, access) --
  `tooling:roadmaps/multi-bundle-sets` for the state of the epic and the
  Decisions it links; terms in `tooling:glossary/bundle-set`; what a CLI command
  does over several bundles in `tooling:decisions/cli-acts-on-every-writable-bundle`.
- **Durable architectural choices** (why something is built the way it
  is, not just what it does) -- `tooling:decisions/*`.
- **Documentation surfaces and published pages** (where each kind of docs
  lives, how it is written, and which pages are rendered from the bundle) --
  `tooling:surfaces/*`, `tooling:publications/*`.
- **This repository's own writing rules** (the style `house/docs` that the pages are held to) -- `okf/bundles/tooling/style.ts`.
- **Rules contributors and agents must follow** -- `tooling:conventions/*`.
  The bullets below are the ones a session needs immediately; full
  rationale and citations live in the bundle.
- **Contracts other code depends on** (the CLI, the config schema, the
  plugin's hooks, the MCP stub) -- `tooling:interfaces/*`.
- **External material this repo must cite reliably** --
  `tooling:references/okf-spec`.
- **The typed probe workspace** (a ghost workspace: real to the tooling,
  excluded from release/CI/coverage) -- `scratchpad/CLAUDE.md`,
  `tooling:modules/scratchpad`, `tooling:glossary/ghost-workspace`.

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
pnpm test:okf     # OKFIT_TEST_TIER=okf: the test files that read the mounted pages
pnpm ci:okf       # mounts the pages and runs okfit over them: okf:check, the okf tier, test:bats:okf (the bot's OKF lane)
pnpm test:bats    # BATS for plugin shell scripts, except the one test that reads the mounted pages (test:bats:okf)
pnpm claude       # Claude Code with the local plugin loaded
pnpm vscode:install  # build, package, reinstall the extension locally
```

A test that reads the mounted pages goes in a file of its own, named in
`OKF_TESTS` (`lib/scripts/test-tiers.ts`): the other CI lanes do not mount them. It judges okfit,
never what a page says.

Run one package's tests with `pnpm vitest run packages/core`. The tiers, the
rules for adding a test file and the e2e children's built siblings are in
`tooling:decisions/test-tiers`. The
`okfit` CLI's own commands (`validate`, `init`, `context`, `verify`,
`sync`) are documented in `tooling:interfaces/cli-commands`.

## Build and release

Never set `"private": false` in a source `package.json`; no changesets until
Spencer calls the initial release. Mechanics (the dual build, versioning,
`@okfit/ai-plugins`' tag-only publish): the workspace module, `tooling:modules/workspace`.
