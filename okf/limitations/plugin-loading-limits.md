---
type: Limitation
title: An editor may need a restart to see that a plugin can load now
description: okfit remembers a failed import until the module's text or the package's version changes, does not watch for a plugin that was not found, reads only the entry module for changes, and refuses npm aliases; a new process starts afresh and keeps only the last of these.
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
  at: 2026-12-29T00:50:50Z
x-okfit-integrity:
  generated:
    body: d1566678628729f7
---

# An editor may need a restart to see that a plugin can load now

## Condition

A process that lives long, such as the language server or the MCP server, has met a plugin, and then something other than the plugin's own module changes. Or a package is installed under an npm alias.

## Symptom

- **A failed import is remembered.** When a module fails to import, that result is kept until the module's text changes or, for a package, its version does. Installing a dependency the module lacked changes neither, so the same `plugin-unloadable` finding stays until the editor or the server restarts.
- **A plugin that was not found is not watched.** When the file does not exist or the package is not installed, there is no file to watch. Creating the file or installing the package is seen when the project's config changes, or after a restart.
- **Only the entry module is read for changes.** An edit to a file the entry module imports is not seen in the same process, because Node keeps what it imported. The entry module can be imported in at most 64 versions by one process; the finding then says to restart it.
- **A module that changed while it was loading** is not used in that version until okfit starts again.
- **An npm alias is refused.** With `"recipes": "npm:@acme/recipes@1.2.0"` in `package.json`, the plugin declared as `package = "recipes"` is `plugin-unloadable`, and the finding names the package that is installed under that name.

## Why it is acceptable, and what would fix it

A command such as `okfit validate` starts a new process, so none of the first four limits holds there. Restart the language server, or the editor, after installing what a plugin needs. Build a plugin into one file to have every edit seen.

An alias is refused so that the name in the config is the name of the package that runs: a reader of the config can look it up. Declare the package under its own name.

Watching the directory a module may appear in, and a failed module's own imports, would remove the first two limits. Node has no way to forget a module it imported, so the third needs a process of its own for the plugins.
