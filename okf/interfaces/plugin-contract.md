---
type: Interface
title: The plugin contract
description: What a plugin is to okfit, the one definition its module exports, the profiles in it, the checks it gives and the PluginApi they are built with, the names and codes, the contract version, how a plugin is loaded, and the findings a refusal makes.
x-okfit-kind: api
resource: ../../packages/core/src/Plugin.ts
status: stable
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/sdk/src/index.ts
    title: definePlugin, defineProfile and the types an author imports.
  - resource: ../../packages/engine/src/plugins/load.ts
    title: What is asked of the checks a plugin returns.
  - resource: ../../packages/engine/src/plugins/resolver.ts
    title: Where a module may be, and the bounds of a load.
generated:
  by: okfit/claude-code
  at: 2026-12-29T04:10:09Z
x-okfit-integrity:
  generated:
    body: 72d42ea12a1353f9
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:41Z
    content: 2e7f12d8431f2121
    resources:
      '../../packages/core/src/Plugin.ts': aaa2177d35c83d4c
      '../../packages/sdk/src/index.ts': 4cfd8e01b014b01f
      '../../packages/engine/src/plugins/load.ts': 4aa0aa99ee2f9d49
      '../../packages/engine/src/plugins/resolver.ts': 59fce19cf7a7b9be
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:41Z
---

# The plugin contract

A plugin is one ES module whose default export is a plugin definition. A project declares it in [`[plugins.<name>]`](okfit-config-schema.md#pluginsname), and okfit then runs it. The contract is the part of `@okfit/core` a plugin author depends on: the `Plugin` object and the types it names. An author imports them from [`@okfit/sdk`](../modules/sdk.md). Why it has this shape is [the Decision](../decisions/declared-plugins.md).

## The definition

`definePlugin` of `@okfit/sdk` returns what it was given and adds `contract: 1`. It judges nothing at run time. `Plugin.decode` judges the definition when okfit loads it. The decode is strict: a key it does not know, at any depth, is a problem. It reports every problem at once, each with its key path.

| Key | Holds |
| --- | --- |
| `contract` | `1`, which `definePlugin` writes |
| `name` | Required. The name the project declares the plugin under, and the namespace of its codes, checks, styles and profiles |
| `description` | What the plugin is for, in a line. `okfit context` does not print it |
| `types`, `tags` | The definition tables `okfit.toml` has under `[types]` and `[tags]`. A type may have a `scaffold` and a [`shape`](okfit-config-schema.md#typesnameshape) |
| `styles` | [Writing styles](okfit-config-schema.md#stylesname-and-bundle-style), which a bundle names as `"<plugin>/<style>"` |
| `codes` | The codes the plugin's checks emit, by name without the namespace: `description` and `default` severity |
| `profiles` | What a bundle can choose, by name. Below |
| `checks` | A function that gets okfit's values and returns the checks. Below |

A key that belongs to a profile (`lint`, `concepts`, `layout` and the rest) at the top level is a problem that says so.

## A profile

A profile is what a bundle gets when it writes `[bundle] profile = "<plugin>/<profile>"`. A plugin may have none: it then gives checks, codes and styles only.

| Key | Holds |
| --- | --- |
| `description` | One line, which `okfit context` prints |
| `types`, `tags` | Names the plugin defines. Left out, the profile brings all of them. A name the plugin does not define is a problem, and does not compile |
| `concepts` | The frontmatter rules for every concept, as `[concepts]` has them |
| `bundle` | `non_concepts` only. The bundle's `name`, `path` and `profile` belong to the project |
| `lint` | Severities of the plugin's own codes and of core's codes about content. `PROFILE_MAY_DEFAULT` lists what is allowed: a code that guards trust, provenance, confinement or the config is refused |
| `markdown` | `rules`: the settings of markdown rules |
| `overrides` | [Severities for some of the files](okfit-config-schema.md#overridesid). Each has `files`, `kinds` or both, and its `lint` is held to the same list |
| `layout` | What `okfit init` scaffolds |
| `docs_presets` | The docs-surface presets the profile offers |

A path in `layout` or a preset is relative and stays inside the bundle (`Plugin.bundlePathProblem`).

## Names, ids and codes

- A plugin's `name` starts with a lower-case letter and has two to 32 lower-case letters, digits and hyphens. It may not be `none`, a bare core `[lint]` key (today `stale`) or one of `core`, `okf`, `okfit`, `markdown`, `markdownlint`, `shape`, `style`, `security`, `profile` and `migrate`. Only the plugin okfit ships may be named `okfit`.
- The name of a code, a check or a profile starts with a lower-case letter and has at most 64 characters (`Plugin.LOCAL_NAME_PATTERN`). A code or a check may not be `default`, nor a name every object already has, such as `constructor`. A code may not have the name of a core code. A profile may not be `none`.
- A code and a check id are written `<plugin>/<name>` everywhere but in the keys of `codes`. There is no bare alias.
- The project sets the severity of a plugin's code in `[lint.<plugin>]`, each hyphen written as an underscore: `[lint.recipes] missing_photo = "off"`. A key there that no loaded plugin declares is `config-unknown-key`. A plugin's table has no `default` key.
- The codes of okfit's own plugin are `okfit/project-missing`, `okfit/project-multiple`, `okfit/project-not-at-root`, `okfit/publication-drift` and `okfit/publication-orphan`, set in `[lint.okfit]`.
- A finding with a plugin's code is reported under the source `profile`. The name of that source did not change.

## The checks

`checks` is `(okfit: PluginApi) => ReadonlyArray<AnyCheck>`. It is called once for each load and returns the list itself, not a promise. `okfit` is a frozen object with nine members of the running okfit: `contract`, `Check`, `Facts`, `Diagnostic`, `DiagnosticRange`, `DiagnosticFix`, `Effect`, `Path` and `Digest`. Build every check and every Effect with these. A repository's dependencies and a globally installed okfit hold different copies of `effect`, and the runner cannot run an Effect from another copy.

Each check is made with `okfit.Check.make` and has:

- `id`: `<plugin>/<name>`, given once.
- `codes`: the plugin's own codes, each declared in `codes`, or core lint codes. Never a conformance code or a `markdown/<alias>` code.
- `source: "profile"` and `status: "implemented"`, always.
- `scope`: `document` or `bundle`. A `document` check does not run for a file where all its codes are `off`, so give a check that reports about other files the scope `bundle`. The scope `set` is core's own.
- `kind`: `memoized` or `opaque`, and `requires`, a list with `git`, `disk` or both, when it reads them.
- `refresh`, for an `opaque` check only: when its stored result has to run again. It is `{ maxAge }`, a `Duration` from any copy of `effect`, or `{ reads, check }`, facts as in `reads` and a function that answers a boolean, `okfit.Check.refresh(reason)` or `okfit.Check.reuse(reason)`. With no `refresh` the check runs at every full validation.
- `documents`: `"bundle"`, or left out, which means the same. `onEdit`: `"skip"`, so that the check does not run while the user types, or left out.
- `run`: a function that returns an Effect of a list of diagnostics.
- `reads`: facts of `okfit.Facts` by a name of your choice, which `run` gets back under the same names in `values`.

A check the running okfit could not run refuses the whole plugin. okfit reads each field once, into a frozen copy of its own, so changing a check after `checks` returned it does nothing.

A promise is refused wherever okfit wants a value or an Effect. As the default export, as what `checks` returns or as one of the checks, it refuses the plugin. So `run` cannot be `async`: a `run` that returns a promise is a failure of that check, reported as a finding, and so is a refresh `check` that answers one. Wrap a promise in `okfit.Effect.tryPromise` inside the Effect.

A check's diagnostic may carry a `fix` ([why](../decisions/fixes-on-diagnostics.md)), built with `okfit.DiagnosticFix.make` or as plain data: a one-line `title`, `edits` (each `offset`, `length` and `content`, over the text of the diagnostic's own file without a byte order mark), and `safe`. `okfit lint --fix` applies it when `safe` is `true`, and the editor offers it either way. okfit removes hidden characters from the title and the text, ignores a `group`, and drops a fix whose edits overlap, leave the text or start or end inside a character or a CRLF, that throws when it is read, or that is not of this form; the finding is reported all the same. Several inserts at one offset are written in the order they are listed, before a replacement that starts there.

`okfit.Facts` is `ProfileFacts`, a frozen object of fifteen facts and not every fact core has: `Document`, `LinkTargets`, `SupersededByTarget`, `Bundle`, `Now`, `TypeRules`, `Tags`, `Scaffolds`, `Actors`, `ConfigFile`, `NonConcepts`, `Layout`, `DeclaredVersion`, `Walk` and `ReferencedConcepts`. A fact core adds for its own checks (`Outline`, `OutlineShape`, `Markdown`, `MarkdownSettings`, `Shapes`, `Prose`, `Style`, `OverrideSelectors` and `UnknownLintKeys` today) is not in it, and a check that reads one refuses the plugin. A plugin defines no facts of its own.

A check reads another bundle only through a published fact, and never loads one. That fact is `ReferencedConcepts` (bundle scope). It is a read-only map from a named reference to `{ bundle, id, body }`:

- The key is the reference as the bundle wrote it, with no space around it, such as `kit:modules/core.md`.
- `bundle` is the name of the bundle in the set, and `id` is the concept's id there.
- `body` is the digest of the concept's body, the one `x-okfit-renders[].body` is stamped with. A change of its frontmatter alone leaves it.

The map holds the path fields and body links that are a concept of a loaded bundle. It leaves out a name that is not declared, a bundle that is not mounted, a path that is missing or cannot be read, and a plain file. It is empty for a bundle that declares no references. It carries no text, frontmatter or path on disk of the other bundle. A check that reads it reruns only when an entry changes. On a keystroke the other bundles are as the last load left them.

## The contract version

`Plugin.CONTRACT` is `{ current: 1, supported: [1, 1] }`. A definition with another positive whole number in `contract` is `plugin-contract-unsupported`, and nothing else of it is judged, because another contract may have another shape.

**Before okfit 1.0.0 the version does not move.** Contract 1 changes in place until then: a key or a member may be added and the number stays 1. An okfit released before such an addition answers `plugin-unloadable` for a plugin that uses it, so until 1.0.0 a plugin and the okfit that loads it are upgraded together.

**From okfit 1.0.0 on, any addition a plugin can come to depend on is a new contract version**: a key, a `PluginApi` member, a fact, a new value of an existing key. An older okfit then refuses a newer plugin with the message "the plugin was written for contract N; this okfit supports M". A change under which a plugin written for the current contract keeps working is not a new version.

## Loading

The engine loads every plugin the same way, built-in or not. A front end passes okfit's own plugins (`BUILTIN_PLUGINS` of `@okfit/profiles/builtin`) to `PluginResolver.layer({ builtins })`. The engine does not import that subpath.

1. The module is found and read. A `path` is relative to the project root of the config that declares it, and must stay inside the repository by real path. A `package` is looked for as `node_modules/<name>` from the project root up to the repository root, then in the cache that [`okfit plugins install`](cli-commands.md#okfit-plugins-install) fills, and its entry is the one Node would import. The name in its `package.json` must be the declared one, and so must its version when the config gives one. A package ships JavaScript, because Node reads no TypeScript inside `node_modules`. A package that is to be downloaded by okfit has everything it imports bundled into it, `@okfit/sdk` included: one with `dependencies` is refused.
2. The module is imported. It may be 1 MiB at most, and an import that has not settled after five seconds is given up. A failed import is tried again the next time okfit resolves the plugin.
3. The default export is decoded, and its `name` is compared with the name it was declared under.
4. `checks` is called and every check it returned is judged.

Any problem refuses the plugin whole: nothing is half loaded. What a load gives is frozen, and bundles that declare a plugin in the same words share it.

A plugin edited into one that does not load leaves the last good one in force in a long-lived process, with the finding. That is for the text of the module alone. A module that is gone, or a package of another version than the declared one, is a refusal. An editor watches the path of a missing file, and loads the plugin when the file is there. What a long process does not see is in [plugin loading limits](../limitations/plugin-loading-limits.md).

## What the user sees when a plugin does not load

Each of these is a core lint code with a `[lint]` key that no profile can default and that a mounted bundle's own config cannot set for its consumer:

- `plugin-unloadable` (default `error`): the module, the package or the definition was refused. One cleaned line on the config that declares the plugin, never with an absolute path.
- `plugin-contract-unsupported` (default `error`): the plugin was written for a contract this okfit does not load.
- `plugin-not-loaded` (default `info`): plugins are off here, and the finding says what turned them off ([what keeps a plugin from running](../decisions/declared-plugins.md#what-still-keeps-a-plugin-from-running)).

`plugin-definition-clash` (default `warn`) is for plugins that did load: two define the same type or tag, and it says whose is used.

While a declared plugin is not loaded, no type, tag or code of the bundle is called unknown. A bundle whose profile is of that plugin validates against the defaults. `okfit context` lists every declared plugin with its state, `loaded`, `retained` or `refused`, and the reason.
