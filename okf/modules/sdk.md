---
type: Module
title: SDK
description: What a plugin author imports -- definePlugin, defineProfile and the types of a plugin, with nothing imported at run time.
status: stable
resource: ../../packages/sdk
x-okfit-kind: package
tags:
  - architecture
sources:
  - resource: ../../packages/sdk/src/index.ts
    title: The whole public surface.
  - resource: ../../packages/sdk/__test__/built.test.ts
    title: Holds the built entry to importing nothing at run time.
generated:
  by: okfit/claude-code
  at: 2026-12-30T10:03:18Z
x-okfit-integrity:
  generated:
    body: 2675ed4cb51f4912
  verified:
    by: human:spencer
    at: 2026-12-30T16:15:30Z
    content: 51725726887d977a
    resources:
      '../../packages/sdk/src/index.ts': 8b93b349b32e8cfc
      '../../packages/sdk/__test__/built.test.ts': 7073dfdc97293ac5
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:45Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
---

# SDK

## Purpose

`@okfit/sdk` is what a [plugin](../glossary/plugin.md) is written with. `definePlugin` returns the definition it was given with `contract: 1` added, and `defineProfile` types a profile that has a file of its own. `defineStyleRule` and `defineStyle` do the same for a writing-style rule and a style that have files of their own. The package also exports the types a plugin names: `PluginDefinition`, `ProfileDefinition`, `PluginApi`, `AnyCheck`, those of a profile's layout and presets, and those of the [writing-style rules](../interfaces/plugin-contract.md#writing-styles).

The contract itself is [Core](core.md)'s, in `Plugin.ts` ([the plugin contract](../interfaces/plugin-contract.md)). This package types it and judges nothing at run time: okfit does that when it loads the plugin. What the compiler can see, `definePlugin` refuses at compile time: a key that does not exist, and a type or a tag that a profile lists and the plugin does not define. It also refuses a key that belongs to another kind of style check. A style rule's name is a string to the compiler, so a misspelt one shows when okfit loads the plugin.

okfit's own plugin in [Profiles](profiles.md) is written with it too, so the package has a real user in this repository.

## Rules

- **It imports nothing at run time.** Every import in `src/` is an `import type` from `@okfit/core`. Bundled into a plugin, the package is four small functions. An author who publishes a plugin bundles it, because `okfit plugins install` refuses a package with `dependencies`. A test reads the built entry to hold it.
- **Its declarations name `@okfit/core` alone**, so that is its one dependency. A type of `effect` reaches an author through core's own declarations.
- **It exports no `Check`, `Facts` or `Effect` value.** A plugin builds its checks with what okfit passes to `checks`, because okfit cannot run an Effect another copy made ([why](../decisions/declared-plugins.md)).

## Dependencies

It sits between core and profiles in the layering of [the workspace](workspace.md): `profiles` depends on it, and it depends on `core` for types only.
