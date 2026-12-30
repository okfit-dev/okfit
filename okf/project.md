---
type: Project
title: okfit
description: Node.js tooling for the Open Knowledge Format (OKF) v0.3, published under the @okfit npm scope.
status: stable
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: f9fa610a8b8c79d2
---

# okfit

## Purpose

okfit is Node.js tooling for the Open Knowledge Format (OKF) v0.3, built on
Effect, published under the `@okfit` npm scope (`README.md:1-3`), and it still
reads v0.2 bundles. OKF itself
is a directory of Markdown files with YAML frontmatter that captures what a
project is and should be, with provenance, trust, and lifecycle as
first-class fields (`README.md:5`). okfit has two roles: it is the successor
to the design-docs workflow for keeping a repository's knowledge base
current, and it is also a general OKF toolkit usable on any conformant
bundle, including Google's own data-catalog-style bundles (`CLAUDE.md:7-11`;
spec section 1).

## Boundaries

The bundle splits into five packages plus a Claude Code plugin, each with a
single owned concern (`README.md:9-15`, `CLAUDE.md:18-27`):

- `@okfit/core` -- spec-level schemas, bundle loading, the link graph, and
  validation. Core has no opinions of its own; opinions belong in
  `@okfit/profiles` or config, never in core (`CLAUDE.md:37-38`).
- `@okfit/sdk` -- what a [plugin](glossary/plugin.md) is written with: `definePlugin` and its types.
- `@okfit/profiles` -- the plugin okfit ships, whose [profile](glossary/profile.md) is `software-project`.
- `@okfit/cli` -- the `okfit` command line.
- `@okfit/mcp` -- the `okfit-mcp` Model Context Protocol server.
- `@okfit/plugin` -- the one meta-package a consuming repository installs.
- `plugin` -- the okfit agent plugin: a pluginfinity source built into a
  Claude Code plugin and a GitHub Copilot plugin; a private, release-only
  workspace package (`@okfit/ai-plugins`), tagged but never published to npm
  (`plugin/CLAUDE.md:3-10`).

The D/P/K/M/F ruling ids cited throughout this bundle (for example D-6, K-7,
M-20) refer to design records kept outside this repository, local and
gitignored; the bundle text itself is self-contained and never depends on
resolving one of those ids to read.

## Scope: several bundles

okfit still assumes the common case of one bundle committed at `okf/` and works on
it with no configuration change. It also works on a bundle set: several bundles
described by one config, each validated by its own config, wherever it sits, with
named references between them and into the code they describe, and a bundle that
lives in another repository (a submodule, an ignored clone or a plain directory,
used as found). See [Several bundles, mounted bundles and
visibility](roadmaps/multi-bundle-sets.md) for what is built and what is not, and
the [bundle set](glossary/bundle-set.md) glossary term.

## Non-goals

Phase 1 deliberately excludes:

- Listing the Claude Code plugin in the `spencerbeggs/bot` marketplace
  (`plugin/CLAUDE.md:3-10`) -- deferred until phase 1 is dogfooded,
  which is what this bundle is for.
- A GitHub Action -- later; it becomes its own repository.
- Fetching or updating a mounted bundle, writing to one through a pull request,
  and finer access rules than read and read-write -- later slices of the
  multi-bundle roadmap; today okfit reads the paths it is given.
- A general git-submodule manager.
- A VS Code extension -- later.
- Executing or attesting computations -- `@okfit/core` only models the
  Attested Computation frontmatter; it never executes or attests one itself.
