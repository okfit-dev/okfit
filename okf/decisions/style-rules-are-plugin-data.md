---
type: Decision
title: Style rules are plugin data
description: Writing-style rules are plain data that a plugin exports, connected in one graph over all plugins; a config selects a style and defines none.
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/core/src/StyleRule.ts
    title: What a rule, a group and a style hold.
  - resource: ../../packages/core/src/StyleBook.ts
    title: The graph of the rules of all plugins.
  - resource: ../../packages/profiles/src/okfit/styles/index.ts
    title: The style okfit ships.
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T10:03:18Z
x-okfit-integrity:
  generated:
    body: d5a7a94f9e4a7e6e
  verified:
    by: human:spencer
    at: 2026-12-30T16:15:32Z
    content: cf7da41260285649
    resources:
      '../../packages/core/src/StyleRule.ts': 433ad9e6ab87b0f0
      '../../packages/core/src/StyleBook.ts': 96313b366aca5c36
      '../../packages/profiles/src/okfit/styles/index.ts': ef2c1351af51303b
verified:
  - by: human:spencer
    at: 2026-12-30T16:15:32Z
---

# Style rules are plugin data

## Context

A bundle can select a writing style, and okfit then reports text that departs from it. A rule about a word is only useful with its reason, the sense it is about and an example. It also needs a way to say that the word is right in this place and wrong in that one. A project has words of its own beside the general ones, and wants to add them to a style without a copy of it. Somebody who writes, a person or an agent, wants to ask which word to use before a check reports the wrong one.

## Decision

- **A rule is data in a plugin.** A plugin exports `style_groups`, `style_rules` and `styles` as plain tables ([the keys](../interfaces/plugin-contract.md#writing-styles)). okfit searches the prose, and the plugin only says what to look for. So every rule can be listed, looked up, drawn and checked against its own examples without running anything of the plugin's.
- **The rules of all plugins make one graph.** A style includes rules, a rule is in a group, and rules point at related and contrasting ones. A rule prefers one word and replaces others. One graph answers "which rules know this word" and finds a contradiction between two plugins that neither of them can see alone.
- **A plugin may change its own part of the graph with code.** The tables fill the graph, and `style_graph` can then add connections that are easier to work out than to write. It can change nothing of another plugin's.
- **A style extends another one.** A project's style starts from `okfit/plain`, adds its own rules, and removes or changes a rule for itself alone.
- **A config selects a style and never defines one.** `[bundle] style` names it. The plugin is in the project's config already, and [declaring it is trusting it](declared-plugins.md).
- **A rule either reports or only advises.** A spelling that is wrong in one sense and right in another would give false findings, so it is marked as advice. A lookup shows it and `okfit validate` does not.
- **A finding names its rule.** The message ends with the rule's id, and `okfit style <id>` or the MCP tool `find_style_rules` prints the rest. Neither puts the whole style in front of a reader who asked about one word.
- **okfit ships one style, `plain`, and selects it for nobody.** It is okfit's own advice, and a project turns it on by name.

## Alternatives rejected

- **Rules as a table in the config.** A `[styles]` table in `okfit.toml` could hold a list of phrases and a limit. It could not hold a regular expression that is checked when it is written, type errors in an editor, a test, or a style that several repositories take from one package. Two places to define a style would also need a rule for which one wins. The table is no longer read, and a config that has one gets a finding that says what to do.
- **A graph object as the only way to write rules.** A plugin would build nodes and edges by hand. That is much to learn for a list of words, and `effect` marks its `Graph` module unstable, so every plugin would depend on it. The tables do not, and `style_graph` is there for the few that want it.
- **A rule as a function that gets the text.** It could find anything. But okfit could not say what such a rule looks for, find it by a word, or see that it contradicts another. A plugin that needs a function has [`checks`](../interfaces/plugin-contract.md#the-checks) with a code of its own.

## Consequences

- A project with words of its own has a plugin, if only a small file. It needs `@okfit/sdk` for the types.
- A mistake in the rules is a finding of its own, [`plugin-style-invalid`](../interfaces/okfit-config-schema.md#plugin-style-invalid), and the rest of the plugin still works.
- A mounted bundle whose plugins may not run has only the styles okfit ships.
- A regular expression in a rule runs with no time limit ([the limitation](../limitations/style-rule-patterns.md)).
- `style_graph` can need a change when okfit moves to a new version of `effect`.
