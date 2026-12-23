---
type: Limitation
title: A regular expression in a markdown rule's settings can hang okfit
description: "A markdown rule's setting that is a regular expression, or goes into one, runs as written, so a pattern that backtracks without end stops the run; it can come from a mounted bundle's config or from a markdownlint comment in a document."
x-okfit-bounds: ../interfaces/okfit-config-schema.md
tags:
  - security
  - performance
sources:
  - resource: ../../packages/core/src/internal/checks/markdown.ts
    title: The settings are passed to the rules of the kit as they are written.
  - resource: "npm:@effected/markdown-lint"
    title: The rules compile the patterns with RegExp.
status: draft
generated:
  by: okfit/claude-code
  at: 2026-12-23T16:45:55Z
x-okfit-integrity:
  generated:
    body: 7c2900ce5ef4b03b
---

# A regular expression in a markdown rule's settings can hang okfit

## Condition

A markdown rule is on, and one of its settings makes a regular expression that backtracks without end on some line of
the file: `front_matter_title` (`single-title`, `first-line-heading` and other heading rules), `ignored_pattern`
(`link-fragments`), a heading of `required-headings` that starts with `%`, or the `punctuation` of
`no-emphasis-as-heading`, which goes into a character class unescaped. The pattern comes from a config or from
a `<!-- markdownlint-configure-file ... -->` comment in the document itself. A mounted bundle is checked under its own
config, so the author of a mounted repository can turn on the rule and write the pattern.

## Symptom

`okfit validate`, an MCP call or the language server stops answering while the rule runs. With `(a+)+$` each character
more in the line doubles the time: 26 characters took 0.6 s, so a line of 40 takes hours. No file is written and no code runs:
the harm is the hang.

## Why it is acceptable, and what would fix it

Every rule that takes a pattern is `off` until a config turns it on, and markdownlint takes the same patterns. A JavaScript regular
expression cannot be stopped once it runs, so okfit cannot put a time limit on one. The fix belongs in the kit, which
compiles the patterns: refuse one that can backtrack without end, or match with an engine that cannot.
