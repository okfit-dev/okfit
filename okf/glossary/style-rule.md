---
type: Glossary
title: Style rule
description: A rule of a plugin about how the prose of a bundle is written, put in a group and chosen by a writing style; not a Markdown rule.
tags:
  - config
  - docs
sources:
  - resource: ../../packages/core/src/StyleRule.ts
    title: What a style rule holds.
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T10:03:18Z
x-okfit-integrity:
  generated:
    body: c804321648e8b415
  verified:
    by: human:spencer
    at: 2026-12-30T16:15:35Z
    content: e442fdaa2e1c0f28
    resources:
      '../../packages/core/src/StyleRule.ts': 433ad9e6ab87b0f0
verified:
  - by: human:spencer
    at: 2026-12-30T16:15:35Z
---

# Style rule

A **style rule** says how the prose of a bundle is to be written: which word to use for a thing, or how long a sentence may be. A [plugin](plugin.md) defines it, as data ([the keys](../interfaces/plugin-contract.md#a-style-rule)). Its full name is `<plugin>/<name>`, such as `okfit/to`, and every finding it gives ends with that name.

Three words go with it:

- A **writing style** is a choice of style rules, such as `okfit/plain`. A bundle selects one with [`[bundle] style`](../interfaces/okfit-config-schema.md#bundle-style), and a rule reports nothing until the selected style includes it.
- A **group** is a set of style rules about one subject. It is there for the reader of a list and changes no finding.
- A style rule **reports** a word or only **advises** on it. `okfit validate` shows what a rule reports. Advice shows only when somebody looks the word up with [`okfit style`](../interfaces/cli-commands.md#okfit-style).

A style rule is not a **Markdown rule**. A Markdown rule is about how a file is marked up, such as `heading-style` or `line-length`. It is markdownlint's or the project's own, and it is set in [`[lint.markdown]` and `[markdown.rules]`](../interfaces/okfit-config-schema.md#markdownrulesid). Where the sense is not clear from the text, write the whole term and not "rule" alone.
