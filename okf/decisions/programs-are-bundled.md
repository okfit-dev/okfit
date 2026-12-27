---
type: Decision
title: The programs ship bundled, and the libraries do not
description: okfit, okfit-mcp and okfit-lsp are built with the code they run on inside them, so they start from a few files instead of about 1,500; @okfit/cli installs with no dependencies, and the library entries of @okfit/mcp and @okfit/lsp keep their imports.
tags:
  - deps
  - performance
  - release
status: stable
sources:
  - id: cli-build
    resource: ../../packages/cli/effected.toml
  - id: mcp-build
    resource: ../../packages/mcp/effected.toml
  - id: lsp-build
    resource: ../../packages/lsp/effected.toml
  - id: self-contained-test
    resource: ../../packages/plugin/__test__/e2e/selfContained.e2e.test.ts
generated:
  by: okfit/claude-code
  at: 2026-12-27T14:42:28Z
x-okfit-integrity:
  generated:
    body: 2fce2e12d0dd2c5c
  verified:
    by: human:spencer
    at: 2026-12-27T15:41:38Z
    content: b648f1d8c32ca431
verified:
  - by: human:spencer
    at: 2026-12-27T15:41:38Z
---

# The programs ship bundled, and the libraries do not

## Context

`okfit --version` loaded 1,529 files, 15 MB, and took 0.47 seconds. Half of that was `effect`. Hooks start the CLI many times in a session, so each start counts. The GitHub Action also needs a copy of okfit it can carry with it.

Measured on a Mac with Node 26, median times:

| Build | `--version` | Size |
| --- | --- | --- |
| Separate packages (through the test loader) | 0.47 s | 1,529 files |
| Bundled | 0.15 s | about 10 MB with declarations |
| Bundled, with Node's compile cache | 0.10 s | the same |
| Single executable, with a code cache | 0.09 s | 152 MB for each platform |

## Decision

**The three programs are bundled.** `effected.toml` in each package inlines every runtime dependency into the program.[^cli-build][^mcp-build][^lsp-build] The output is not minified, so a stack trace can be read, and minifying did not make it faster.

**`@okfit/cli` has no dependencies.** Its published manifest drops them. The source manifest keeps them, because the build and the changesets read them.

**The library entries stay as they were.** `@okfit/mcp` and `@okfit/lsp` also export code for an embedder. Only `./main`, which the bin runs, is bundled. The `.` entry keeps its imports, so an embedder and the library share one `effect`, and its declarations can name the kit's types. These two packages therefore still list dependencies.

**Betterleaks stays outside.** `@betterleaks/sdk` is native code and the user's choice to install. Each of the three packages names it as an optional peer, because each now imports it itself.

**A test runs each program alone.** It copies the built package to an empty directory and asks it a real question. A dependency missing from the `bundle` list stays an import, and the test fails.[^self-contained-test]

## Alternatives rejected

**A single executable.** It starts no faster than the bundle with a compile cache, and it is a large signed download for each platform. Its one advantage is running without Node. Nobody has asked for that yet.

**Turning on Node's compile cache.** It saves about 0.05 seconds. It keeps compiled code in a shared temporary directory, where another user of the machine could put files first. A user can still set `NODE_COMPILE_CACHE`.

**Bundling the library entries too.** Their declarations name types from `effect` and the kit. Inlining those declarations fails the build, and leaving them as imports needs the dependencies anyway.

## Consequences

- An installed okfit no longer depends on which kit version its host resolves. [The exact pins](tool-kit-ranges.md) still decide what goes into the bundle.
- A project's own profile or rule module loads as before. The contract passes it what it needs, and it never shared an `effect` with okfit.
- The bundler writes `THIRD_PARTY_LICENSES.txt` into each package, with the notices of the code inside it.
- The build compiles the `@okfit/*` siblings from source, each with its own version, so it needs no earlier build of them.
- A security fix in a bundled dependency reaches users only through an okfit release.

[^cli-build]: `packages/cli/effected.toml`
[^mcp-build]: `packages/mcp/effected.toml`
[^lsp-build]: `packages/lsp/effected.toml`
[^self-contained-test]: `packages/plugin/__test__/e2e/selfContained.e2e.test.ts`
