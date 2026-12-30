---
type: Decision
title: A plugin is a module the project declares, and declaring it is trusting it
description: Why types, tags, styles, codes, checks and profiles come from one module with no manifest beside it, why okfit runs a declared plugin with no permission step on each machine, why a bundle can take from several plugins, and which limits remain.
x-okfit-supersedes: profile-code-trust.md
tags:
  - architecture
  - config
  - security
sources:
  - resource: ../../packages/core/src/Plugin.ts
    title: The plugin definition, its strict decode, the contract version and PluginApi.
  - resource: ../../packages/core/src/PluginTable.ts
    title: The [plugins.<name>] table.
  - resource: ../../packages/sdk/src/index.ts
    title: definePlugin and defineProfile, which import nothing at run time.
  - resource: ../../packages/engine/src/plugins/gate.ts
    title: Whether a bundle's plugins run at all.
  - resource: ../../packages/engine/src/plugins/resolver.ts
    title: Where a module may be, and what is kept of a load.
  - resource: ../../packages/engine/src/plugins/pluginCache.ts
    title: Where a downloaded package is kept, and when a copy counts.
  - resource: ../../packages/engine/src/plugins/install.ts
    title: What okfit plugins install does with each declared package.
  - resource: ../../packages/engine/src/plugins/download.ts
    title: The download, the npm settings it reads and what it refuses.
  - resource: ../../packages/engine/src/plugins/boundedDownload.ts
    title: How much of a download is read and inflated.
  - resource: ../../packages/engine/src/plugins/tar.ts
    title: What a package's archive may hold.
  - resource: ../../packages/engine/src/plugins/load.ts
    title: The one loader of every plugin, built in or not.
  - resource: ../../packages/engine/src/plugins/compose.ts
    title: What the profile and the other plugins of a bundle give together.
  - resource: ../interfaces/plugin-contract.md
    title: What the contract is, from a plugin author's side.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 9669f1e07c9ed64f
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 550cc2d350b27c84
    resources:
      '../../packages/core/src/Plugin.ts': 006d9e533da42e1a
      '../../packages/core/src/PluginTable.ts': 374a239a03cadaff
      '../../packages/sdk/src/index.ts': 8b93b349b32e8cfc
      '../../packages/engine/src/plugins/gate.ts': 2e21d04ab7659d4f
      '../../packages/engine/src/plugins/resolver.ts': 59fce19cf7a7b9be
      '../../packages/engine/src/plugins/pluginCache.ts': d59c4257ff068c6d
      '../../packages/engine/src/plugins/install.ts': 9cdadacfaa123cde
      '../../packages/engine/src/plugins/download.ts': ff1303b67e87b872
      '../../packages/engine/src/plugins/boundedDownload.ts': 009d8650fb04596c
      '../../packages/engine/src/plugins/tar.ts': 04ebbf976ff78ccd
      '../../packages/engine/src/plugins/load.ts': 4aa0aa99ee2f9d49
      '../../packages/engine/src/plugins/compose.ts': 405346439db9b888
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:36Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A plugin is a module the project declares, and declaring it is trusting it

## Context

Until now a profile from outside okfit was two files, a TOML manifest and a code module ([the old contract](profile-contract.md)). A bundle could name one such profile and nothing else ([how it was found](profile-resolution.md)). Its code ran only when the project's config said `allow_code = true` ([the switch](profile-code-trust.md)) and the user had also granted that repository on that machine ([the grant](profile-code-grants.md)).

That cost more than it gave. An author wrote every check twice, once as a declaration and once as code. A project could not add one house style beside okfit's own profile. Each new clone, worktree, container and CI job needed a permission step before its checks ran. The step guarded against little: a project that declares a linter plugin or a test framework runs that code already, and `npm install` and `npm test` ask nobody.

## Decision

- **A plugin is one ES module.** Its default export is what `definePlugin` of `@okfit/sdk` returns. It has the plugin's name and what it defines: types, tags, [style rules and styles](style-rules-are-plugin-data.md), codes, checks and profiles. There is no manifest file.
- **A profile is a named collection in a plugin that a bundle chooses.** The plugin is what a project declares; the profile is what `[bundle] profile` names, as `"<plugin>/<profile>"` ([plugin](../glossary/plugin.md), [profile](../glossary/profile.md)).
- **A project declares a plugin in `[plugins.<name>]`, and okfit then runs it.** The entry has a `path` or a `package`. There is no switch to turn on and no command to run first. Running okfit in a repository you cloned runs the plugins that repository declares, with your permissions.
- **This reverses the earlier choice on purpose.** okfit used to hold such code until the user allowed it on that machine. Declaring a dependency is already trusting it: whoever adds the entry chooses the code, and a review of the config shows it. okfit now makes the same promise as the other tools of the project, not a stronger one that the project's own scripts would break.
- **A bundle can take from several plugins.** One gives the profile. Any other declared plugin gives its checks, its codes and its styles, and the types and tags its entry lists. When two define the same type or tag, the profile's wins, and `plugin-definition-clash` says so.
- **What ships with okfit is a plugin too.** It is named `okfit`, its module is in `@okfit/profiles`, and its profile is `software-project`. One loader serves it and every other plugin. A front end hands it to the engine with a static import, because the CLI is a bundle in which a lookup by name is fragile. The engine names no plugin.
- **Every code and check id is `<plugin>/<name>`, with no bare alias.** A later core code then cannot collide with a plugin's. The codes that were `software-project/<name>` are `okfit/<name>`.
- **okfit passes its own values to `checks`.** A plugin builds its checks with the `Check`, `Facts` and `Effect` it is given and imports only types. A repository and a globally installed okfit hold different copies of `effect`, and one copy cannot run an Effect of the other.
- **What a check may read is a fixed list.** `Facts` holds fifteen facts, not every fact core has. A new core fact is omitted until it is added on purpose, so core can change its own without breaking plugins. A plugin defines no facts. A test holds the list.
- **One command downloads, and no other does.** `okfit plugins install` gets the declared packages that a project does not have in `node_modules`, for a repository that has no `package.json`, such as one in another language. `okfit validate`, the hooks, the MCP server and an editor never download: a plugin they do not find is a finding that names the command. So okfit fetches a plugin only when somebody asks, and no check or hook waits for a registry.
- **okfit downloads an exact version into its own cache.** With no `version` it downloads nothing and chooses none. `node_modules` is looked in first, so a project that has the package there keeps its own copy. The archive must match the hash the registry gives and stay within fixed sizes.
- **okfit reads the archive itself.** It runs no `tar` program. Each such program decides for itself how to decode a file, so what okfit checked beforehand would not be what gets unpacked. okfit decodes the archive once, in its own process, and what it judged is what it writes.
- **The command that installs runs no plugin.** It runs no script of a package, no plugin and no module of `[markdown.custom_rules]`, also when a copy is there already. A plugin whose code ends the process or never returns could otherwise not be replaced by the command that is there to replace it.
- **The project's `.npmrc` is not read.** The registry and its credentials come from the user's own npm settings. A `.npmrc` in a cloned repository can name any host and can put `${NPM_TOKEN}` in what is sent there, so reading it could hand the user's token to a stranger. A project names a private registry with the key `registry`, which may hold no credentials. A credential goes only to the host it is configured for.
- **A package that needs other packages is not downloaded.** One with `dependencies`, `optionalDependencies` or a peer that is not optional is refused. okfit would have to choose versions, keep a lock file and lay out a tree, which is a package manager's work. An author bundles what the plugin imports, `@okfit/sdk` included, or the project adds the package with its own package manager.
- **The contract version starts to move at okfit 1.0.0.** Until then contract 1 changes in place, and a plugin and the okfit that loads it are upgraded together.
- **A type's scaffold is the key `scaffold`, not `constructor`**, because every plain object already has a property of that name.

## What still keeps a plugin from running

- `load_plugins = false` in the project's config or its local file keeps every plugin off. In a user-level or system config it does so on the whole machine, under `--config` and `--no-local` too. No setting turns plugins on, so a `false` anywhere wins. The old `[profiles] allow_code = false` still counts as one.
- A bundle mounted from another repository runs its plugins only when every declared checkout that holds it is `trusted = true`, or when the project declares the same package with the same name and version. In the second case okfit runs the project's own copy: the package, the version and the registry are those of the project's table, and only `types` and `tags` come from the bundle's. Otherwise a repository the project does not trust could name a registry of its own, serve other code there under the same name and version, and have it run.
- A bundle in a nested git repository that no declared checkout holds runs none.
- An editor workspace that is not trusted runs none.
- Outside any git repository, a config found in a directory above the one okfit looks in runs none, because such a directory may be shared with others. The rest of the config applies. To run its plugins, run okfit in the directory that holds the config, or name it with `--root` or `--config`.
- A plugin is declared in a project's config only. `[plugins]` in a user-level or system config is ignored and reported.
- A module must lie inside the repository that declares it, by real path. A package must be in its `node_modules`, or at the declared version in okfit's own cache, under its own name either way.
- A plugin's profile cannot set the severity of a code that guards trust, provenance, confinement or the config.

A plugin that did not load is a finding with the reason, never silence. No type, tag or code is called unknown because of it.

## Alternatives rejected

- **A manifest file beside the module.** Its one use was to read the definitions while the code was held. With the code no longer held, it only made the author say everything twice and gave the loader two files to match.
- **A permission step on each machine.** It asked again for what the project's own config and lock file already say, and it failed in the places with nobody to answer: CI, containers and new worktrees. A tool that asks before every clone teaches its users to answer yes.
- **One external profile for each bundle, with no plugins.** A project that wanted one more check or style had to copy a whole profile.
- **A `[plugins]` table in the user's config.** A plugin changes what a bundle means, so it must be the same for everyone who works on the project.
- **Peer imports of `@okfit/core` and `effect` by the plugin.** They resolve to other copies than the running okfit has.
- **Downloading a missing plugin when it is needed.** Every check, hook and editor session could then use the network, and opening a repository would fetch code nobody asked for.
- **Running the project's package manager to add the package.** It changes the project's own files, runs the install scripts of other packages, and is no help to a repository that has none.
- **All of core's facts for every plugin.** Each fact would become a promise as soon as core had it.

## Consequences

Read `[plugins]` in a repository's config before you run okfit in it, as you read its `package.json` before you install it. To look at a repository you do not trust, set `load_plugins = false` in your user-level config. okfit then reads the bundle and runs none of its plugins.

`--root` or `--config` that points into another repository makes that repository the project, and the plugins its config declares run. That holds even when the current project mounts the repository as a checkout it does not trust: a checkout's trust says what runs when the current project reads the bundle, not what runs when you name the repository yourself.

Outside any git repository, okfit takes the config of the nearest directory above that has one, but not its plugins. A project that is not under git therefore runs okfit in its own root, or names it, to use its plugins. The earlier check of who owns the files is gone with the grant, so do not run okfit in a directory where others can write the config.

okfit does not contain a plugin. Once a module is imported it can do what the user can, it cannot be unloaded, and one that never returns hangs the process. The limits a reader meets are in [plugin loading limits](../limitations/plugin-loading-limits.md).

`okfit plugins install` runs no plugin's code. The next command that reads the config does.

An author writes one file, and a mistake in it is one finding with the key path. An old config keeps loading: each old key is reported with what to write in its place.
