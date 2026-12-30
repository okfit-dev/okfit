---
type: Limitation
title: A pattern in a style rule can hang okfit
description: A pattern in a plugin's style rule runs with no time limit, so one that backtracks without end stops okfit until the process is killed; declaring the plugin is trusting it.
x-okfit-bounds: ../interfaces/plugin-contract.md
tags:
  - performance
sources:
  - resource: ../../packages/core/src/StyleRule.ts
    title: What is asked of a pattern when the plugin loads.
  - resource: ../../packages/core/src/Style.ts
    title: Where the patterns run.
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T10:03:18Z
x-okfit-integrity:
  generated:
    body: 3e0c209a73c1bcb1
  verified:
    by: human:spencer
    at: 2026-12-30T16:15:34Z
    content: a1471ab712d7b305
    resources:
      '../../packages/core/src/StyleRule.ts': 433ad9e6ab87b0f0
      '../../packages/core/src/Style.ts': 0ce5391ac96e8ce6
verified:
  - by: human:spencer
    at: 2026-12-30T16:15:34Z
---

# A pattern in a style rule can hang okfit

## Condition

The bundle selects a style that has a rule with a [pattern](../interfaces/plugin-contract.md#a-style-rule), and that regular expression can match one text in very many ways. A repetition inside a repetition does that: `(a+)+:` or `(\w+\s?)+:`. okfit tests that a pattern is a valid regular expression and that it does not match an empty text. It does not test how long the pattern takes.

## Symptom

`okfit validate`, an MCP call or the language server stops answering at the sentence that is slow. Ctrl-C does not end the command, because the process cannot react while the expression runs. End it with `kill -9`. Nothing is written.

Each character more in the sentence doubles the time. With `(a+)+:` and a word made of the letter "a" and an exclamation mark, `okfit validate` took 0.8 seconds at 26 letters, 2.7 seconds at 28 and 9.9 seconds at 30. With `(\w+\s?)+:`, one ordinary sentence of 51 characters was not done after a minute.

## Why it is acceptable, and what would fix it

The pattern is code of a plugin that the project declares, and [declaring a plugin is trusting it](../decisions/declared-plugins.md): its checks could hang okfit as well. okfit's own patterns repeat nothing without a limit, and a test holds them to that. The plugin of a repository that is only mounted does not run unless its checkout is trusted.

JavaScript cannot stop a regular expression that is running. A fix would be to refuse a pattern that can backtrack without end, or to search with an engine that cannot.

To avoid it, write short patterns. Give each repetition a limit, such as `{1,40}`, and put none inside another. Run `okfit style --check` on the rule, and give it an example that almost matches.
