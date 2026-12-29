---
type: Limitation
title: An edit to a file that a plugin's module imports is not seen until a restart
description: okfit reads the entry module of a plugin for changes and not the files it imports, one process imports a module in at most 64 versions, and a package installed under an npm alias is refused.
x-okfit-bounds: ../interfaces/plugin-contract.md
tags:
  - config
  - dx
sources:
  - resource: ../../packages/engine/src/plugins/resolver.ts
    title: What a load is kept under, and which refusals have a file to watch.
  - resource: ../../packages/engine/src/plugins/moduleFile.ts
    title: The import, its bounds and the second read.
  - resource: ../../packages/engine/src/plugins/packages.ts
    title: Where a package is looked for.
status: draft
generated:
  by: okfit/claude-code
  at: 2026-12-29T00:55:33Z
x-okfit-integrity:
  generated:
    body: f842d893eaeb23a8
---

# An edit to a file that a plugin's module imports is not seen until a restart

## Condition

A process that lives long, such as the language server or the MCP server, has loaded a plugin, and a file that the plugin's module imports is edited. Or a package is installed under an npm alias.

## Symptom

- **Only the entry module is read for changes.** The module that `path` or the package's entry names is watched and read again. An edit to a file it imports is neither watched nor seen, because Node keeps what it imported. The old code goes on running, with no finding.
- **A process imports a module in at most 64 versions.** After that many edits to one entry module, the finding says to restart.
- **An npm alias is refused.** With `"recipes": "npm:@acme/recipes@1.2.0"` in `package.json`, the plugin declared as `package = "recipes"` is `plugin-unloadable`, and the finding names the package that is installed under that name.

## Why it is acceptable, and what would fix it

A command such as `okfit validate` starts a new process, so neither of the first two limits holds there. In an editor, restart the language server after editing a file the plugin imports, or build the plugin into one file. Node has no way to forget a module it imported, so seeing every edit needs a process of its own for the plugins.

An alias is refused so that the name in the config is the name of the package that runs: a reader of the config can look it up. Declare the package under its own name.
