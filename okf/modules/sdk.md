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
  at: 2026-12-29T04:10:09Z
x-okfit-integrity:
  generated:
    body: 2a68dc89a88240d9
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:45Z
    content: d374d536d55a044e
    resources:
      '../../packages/sdk/src/index.ts': 4cfd8e01b014b01f
      '../../packages/sdk/__test__/built.test.ts': 05f26dec0debfe7c
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:45Z
---

# SDK

## Purpose

`@okfit/sdk` is what a [plugin](../glossary/plugin.md) is written with. `definePlugin` returns the definition it was given with `contract: 1` added, and `defineProfile` types a profile that has a file of its own. The package also exports the types a plugin names: `PluginDefinition`, `ProfileDefinition`, `PluginApi`, `AnyCheck` and those of a profile's layout and presets.

The contract itself is [Core](core.md)'s, in `Plugin.ts` ([the plugin contract](../interfaces/plugin-contract.md)). This package types it and judges nothing at run time: okfit does that when it loads the plugin. What the compiler can see, `definePlugin` refuses at compile time: a key that does not exist, and a type or a tag that a profile lists and the plugin does not define.

okfit's own plugin in [Profiles](profiles.md) is written with it too, so the package has a real user in this repository.

## Rules

- **It imports nothing at run time.** Every import in `src/` is an `import type` from `@okfit/core`. Bundled into a plugin, the package is two small functions. An author who publishes a plugin bundles it, because `okfit plugins install` refuses a package with `dependencies`. A test reads the built entry to hold it.
- **Its declarations name `@okfit/core` alone**, so that is its one dependency. A type of `effect` reaches an author through core's own declarations.
- **It exports no `Check`, `Facts` or `Effect` value.** A plugin builds its checks with what okfit passes to `checks`, because okfit cannot run an Effect another copy made ([why](../decisions/declared-plugins.md)).

## Dependencies

It sits between core and profiles in the layering of [the workspace](workspace.md): `profiles` depends on it, and it depends on `core` for types only.
