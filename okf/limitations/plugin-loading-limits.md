---
type: Limitation
title: An edit to a file that a plugin's module imports is not seen until a restart
description: okfit watches the entry module of a plugin and not the files it imports, Node remembers a module whose code threw, a package is watched in two places only, an exception from a plugin's timer ends the command line, npm aliases in node_modules are refused, and okfit's cache of downloaded plugins is never cleaned.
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
  - resource: ../../packages/engine/src/plugins/pluginCache.ts
    title: When a downloaded copy counts.
  - resource: ../../packages/engine/src/plugins/download.ts
    title: Which npm settings a download reads.
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-29T06:04:54Z
x-okfit-integrity:
  generated:
    body: 0df8e41f467ca462
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:43Z
    content: 949456d08441a150
    resources:
      '../../packages/engine/src/plugins/resolver.ts': 59fce19cf7a7b9be
      '../../packages/engine/src/plugins/moduleFile.ts': 5b50da077be5b13e
      '../../packages/engine/src/plugins/packages.ts': 5a80d05e5fe0948d
      '../../packages/engine/src/plugins/pluginCache.ts': d59c4257ff068c6d
      '../../packages/engine/src/plugins/download.ts': ff1303b67e87b872
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:43Z
---

# An edit to a file that a plugin's module imports is not seen until a restart

## Condition

A process that lives long, such as the language server or the MCP server, has loaded a plugin, and a file that the plugin's module imports is edited, or what kept the plugin from loading is repaired outside its own module. Or a plugin's code throws from a timer. Or a package is installed under an npm alias. Or a plugin is downloaded with `okfit plugins install`.

## Symptom

- **Only the entry module is read for changes.** The module that `path` or the package's entry names is watched and read again. An edit to a file it imports is neither watched nor seen, because Node keeps what it imported. The old code goes on running, with no finding.
- **A missing file or package that the module imports is not watched.** It is picked up the next time okfit resolves the plugin: when the module or the config is saved, or at the next call of the MCP server.
- **A module whose own code threw stays failed.** Node remembers it. A plugin's entry module is tried afresh when its text changes. A file it imports that threw stays failed until a restart, even when both files change. After a syntax error in an imported file, some versions of Node also need a change to the text of the entry module.
- **A package is watched in two places.** An editor watches a package that is not installed at `<project>/node_modules/<name>/package.json`, and in okfit's cache when the config gives a `version`. So it sees `okfit plugins install` at once, but not a package that arrives in a directory above the project. It sees the right version in `node_modules` only when the package manager rewrites the installed `package.json` in place. pnpm puts another version in another directory, so there save the config or restart.
- **A process imports a module in at most 64 versions.** After that many edits to one entry module, the finding says to restart.
- **An exception from a timer ends the command line.** When a plugin's code throws from a timer or another callback nobody waits for, `okfit` ends with Node's own stack and exit code 1, without its report. A promise that a plugin leaves rejected does not do that ([CLI](../modules/cli.md)).
- **An npm alias is refused.** With `"recipes": "npm:@acme/recipes@1.2.0"` in `package.json`, the plugin declared as `package = "recipes"` is `plugin-unloadable`, and the finding names the package that is installed under that name. A copy that `okfit plugins install` downloaded is used instead when there is one, and that is the package really named `recipes`.
- **Nothing cleans the cache of downloaded plugins.** An older version stays until you delete its directory.
- **A changed file in the cache is not always noticed.** okfit compares the names and sizes of the files, not their content. `okfit plugins install --force` downloads the package again.
- **Some npm settings are not seen.** okfit does not read the `npmrc` that ships inside npm. Homebrew sets npm's global directory there, so a global `npmrc` in that directory is missed. Put the setting in your user `.npmrc`.
- **Downloading is not tested on Windows.** No test of `okfit plugins install` runs there.
- **A command that runs while an install replaces a plugin can miss it.** okfit looks again, at most twice, so a finding that the plugin did not load is rare then. Run the command again.
- **`npx` and `npm run` can pass on a project's settings.** npm may export them as `npm_config_*` variables, and okfit cannot tell those from your own. In a repository you do not trust, run `okfit` directly.

## Why it is acceptable, and what would fix it

A command such as `okfit validate` starts a new process, so the limits about watching, remembering and counting do not hold there. In an editor, restart the language server after editing a file the plugin imports, or build the plugin into one file. Node has no way to forget a module it imported, so seeing every edit needs a process of its own for the plugins.

An exception nobody caught leaves the process in a state nobody knows, so the command line does not go on and give a report that may be wrong. Catch it in the plugin.

An alias is refused so that the name in the config is the name of the package that runs: a reader of the config can look it up. Declare the package under its own name.

The cache is small and safe to delete: `okfit plugins install` fills it again. Reading every file of a plugin at each command to compare a hash would cost time in every run, and whoever can write to the cache can write to the user's other files too.
