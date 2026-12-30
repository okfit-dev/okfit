---
type: Module
title: Plugin
description: The meta-package a consuming repository installs to get the okfit CLI, okfit-mcp, and okfit-lsp bins on PATH.
status: stable
resource: ../../packages/plugin
x-okfit-kind: package
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: 09fb06c533094935
---

# Plugin

## Purpose

`@okfit/plugin` is the meta-package. It ships no behavior of its own; it
exists so a consuming repository installs one package and gets all three bins.
The agent plugin's loaders (`plugin/`) run `okfit-mcp`
and `okfit-lsp` from the consuming repository's install of this package
(`packages/plugin/CLAUDE.md:1-6`): `pnpm add -D @okfit/plugin`
(`packages/plugin/README.md:3-7`). The plugin registers those bins as
`mcpServers.mcp` and `lspServers.okfit`, so the six MCP tools reach an
agent as `mcp__plugin_okfit_mcp__<tool>` — see
`okf/interfaces/okfit-mcp.md` — and the language server publishes
diagnostics without a tool call — see [LSP](lsp.md).

## Dependencies, not peers

`@okfit/cli`, `@okfit/mcp`, and `@okfit/lsp` are declared as regular
`dependencies`, each with its own bin shim under `src/bin/okfit.ts`,
`src/bin/okfit-mcp.ts`, and `src/bin/okfit-lsp.ts`. Each shim calls its front end's
`main({ distribution: { name: "@okfit/plugin", version: PLUGIN_VERSION } })`,
so a report or `okfit --version` produced through this package names it
(`via @okfit/plugin <version>`) while a direct install of a front end
reports `distribution: null` — see [The engine version, not the producer
version, is what a report is compared
on](../decisions/comparable-version.md). A package manager links
`node_modules/.bin` entries only for an importer's DIRECT dependencies, so
the peer arrangement the spec calls for could never produce a runnable
bin -- this is settled, not provisional. See [A shared @okfit/engine
package replaces cli-as-copy-contract](../decisions/engine-front-end-split.md)
for the full reasoning and the alternatives rejected.

## Shared bins, proven packed

The three front ends declare the same bin names, deliberately; see [The carrier
keeps its front ends' bin names, proven under
allowSharedBins](../decisions/plugin-shared-bins.md).
`packages/plugin/__test__/e2e/packed-install.e2e.test.ts` installs the packed
tarballs under npm, pnpm and bun (all required in `CI`; the kit
dropped Yarn in `@effected/workspaces` 0.48) and runs this package's own bins with
`runCarrierBin`, so it proves the published artifact rather than the workspace links. It
needs the prod build: it skips without it locally and fails under `CI`.
