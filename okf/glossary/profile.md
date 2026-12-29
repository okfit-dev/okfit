---
type: Glossary
title: Profile
description: A named collection in a plugin that a bundle chooses with [bundle] profile, saying which types and tags it has and how strict the checks are; not the plugin that holds it.
status: stable
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/core/src/Plugin.ts
    title: ProfileDefinition, what a profile may hold.
generated:
  by: okfit/claude-code
  at: 2026-12-29T00:50:50Z
x-okfit-integrity:
  generated:
    body: aa00238bafa94fa1
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:40Z
    content: 60dbc1d4ca5869f9
    resources:
      '../../packages/core/src/Plugin.ts': aaa2177d35c83d4c
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:40Z
---

# Profile

A **profile** is a named collection inside a [plugin](plugin.md) that a bundle chooses: which of the plugin's types and tags the bundle has, which frontmatter keys are required, how severe each finding is, and what `okfit init` scaffolds ([its keys](../interfaces/plugin-contract.md#a-profile)). A bundle has one profile or none. It names it in `[bundle] profile`: `"recipes/cookbook"` for the profile `cookbook` of the plugin `recipes`, `"software-project"` for the one okfit ships, `"none"` for none.

The difference from a plugin is who acts. A project **declares** a plugin, and its code runs from then on. A bundle **chooses** a profile, and that only selects definitions and levels. A plugin can have several profiles, or none and give only checks and styles. A bundle can also use plugins its profile is not of ([how they join](../interfaces/okfit-config-schema.md#pluginsname)).

Some names keep the word from the time when a profile was the only thing that could come from outside okfit. A plugin's finding is reported under the source `profile`, and the facts a check may read are `ProfileFacts`.
