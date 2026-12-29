---
type: Limitation
title: An edit to a file that a plugin's module imports is not seen until a restart
description: okfit watches the entry module of a plugin and not the files it imports, Node remembers a module whose code threw, a package is watched in one place only, an exception from a plugin's timer ends the command line, and npm aliases are refused.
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
  at: 2026-12-29T02:04:37Z
x-okfit-integrity:
  generated:
    body: 776f3054371e9a13
---

# An edit to a file that a plugin's module imports is not seen until a restart

## Condition

A process that lives long, such as the language server or the MCP server, has loaded a plugin, and a file that the plugin's module imports is edited, or what kept the plugin from loading is repaired outside its own module. Or a plugin's code throws from a timer. Or a package is installed under an npm alias.

## Symptom

- **Only the entry module is read for changes.** The module that `path` or the package's entry names is watched and read again. An edit to a file it imports is neither watched nor seen, because Node keeps what it imported. The old code goes on running, with no finding.
- **A missing file or package that the module imports is not watched.** It is picked up the next time okfit resolves the plugin: when the module or the config is saved, or at the next call of the MCP server.
- **A module whose own code threw stays failed.** Node remembers it. A plugin's entry module is tried afresh when its text changes. A file it imports that threw stays failed until a restart, even when both files change. After a syntax error in an imported file, some versions of Node also need a change to the text of the entry module.
- **A package is watched in one place.** An editor watches a package that is not installed at `<project>/node_modules/<name>/package.json` only. It sees the right version of a package only when the package manager rewrites the installed `package.json` in place. pnpm puts another version in another directory, so there save the config or restart.
- **A process imports a module in at most 64 versions.** After that many edits to one entry module, the finding says to restart.
- **An exception from a timer ends the command line.** When a plugin's code throws from a timer or another callback nobody waits for, `okfit` ends with Node's own stack and exit code 1, without its report. A promise that a plugin leaves rejected does not do that ([CLI](../modules/cli.md)).
- **An npm alias is refused.** With `"recipes": "npm:@acme/recipes@1.2.0"` in `package.json`, the plugin declared as `package = "recipes"` is `plugin-unloadable`, and the finding names the package that is installed under that name.

## Why it is acceptable, and what would fix it

A command such as `okfit validate` starts a new process, so the limits about watching, remembering and counting do not hold there. In an editor, restart the language server after editing a file the plugin imports, or build the plugin into one file. Node has no way to forget a module it imported, so seeing every edit needs a process of its own for the plugins.

An exception nobody caught leaves the process in a state nobody knows, so the command line does not go on and give a report that may be wrong. Catch it in the plugin.

An alias is refused so that the name in the config is the name of the package that runs: a reader of the config can look it up. Declare the package under its own name.
