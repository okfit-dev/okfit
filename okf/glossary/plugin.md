---
type: Glossary
title: Plugin
description: A module a project declares in [plugins.<name>], which defines types, tags, styles, codes, checks and profiles; not the agent plugin and not the @okfit/plugin package.
status: stable
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/core/src/Plugin.ts
    title: The definition a plugin's module exports.
generated:
  by: okfit/claude-code
  at: 2026-12-30T10:03:18Z
x-okfit-integrity:
  generated:
    body: e8e54a81b8b6c43e
  verified:
    by: human:spencer
    at: 2026-12-30T16:15:30Z
    content: 5e0bc01f26117fc5
    resources:
      '../../packages/core/src/Plugin.ts': 006d9e533da42e1a
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:38Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
---

# Plugin

A **plugin** is a module that a project declares in its config, as `[plugins.<name>]`, and that okfit then runs. It defines things for a bundle to use: concept types, tags, [style rules](style-rule.md) and writing styles, codes, checks and [profiles](profile.md). It is written with `definePlugin` of [`@okfit/sdk`](../modules/sdk.md), as a file of the project or as an npm package, and it has no manifest beside it ([the contract](../interfaces/plugin-contract.md)).

okfit ships one plugin of its own, named `okfit`. It needs no declaration, and its code lives in [`@okfit/profiles`](../modules/profiles.md).

Two other things in this repository have the word in their name, and neither is a plugin in this sense:

- The **agent plugin** ([`@okfit/ai-plugins`](../modules/ai-plugins.md), in `plugin/`) is what Claude Code and GitHub Copilot install. It brings skills, hooks and servers to an agent.
- **`@okfit/plugin`** ([its module](../modules/plugin.md)) is the npm package that installs the command line, the MCP server and the language server together.

Where the sense is not clear from the text, write "the agent plugin" or the package's name for these two, and "plugin" alone for the module.
