---
type: Decision
title: Exactly one Project concept, at the bundle root
description: The software-project profile requires exactly one Project concept and requires it to live at the bundle root, enforced as three findings that are errors by default.
tags:
  - architecture
generated:
  by: human:spencer
  at: 2026-12-30T18:44:08Z
status: stable
verified:
  - by: human:spencer
    at: 2026-09-07T20:49:08Z
  - by: human:spencer
    at: 2026-10-11T14:21:44Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
x-okfit-integrity:
  generated:
    body: 107c0c2b814505f5
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: e30ff8687e2b6a55
---

# Exactly one Project concept, at the bundle root

## Context

The `software-project` profile needs exactly one root concept describing the
whole repository, but nothing in core's schema-level type system enforces
cardinality or position for any concept type — that enforcement has to live
in the profile layer instead.

## Decision

Profiles owns a check returning diagnostics with codes `okfit/project-missing`, `okfit/project-multiple` (one per extra Project), and `okfit/project-not-at-root`, all `error` by default, checked independently of each other (ruling P-21; implemented by the `okfit/project` check at `packages/profiles/src/okfit/project.ts` — two Projects with one of them nested yields three diagnostics at once, not one). The three are codes of okfit's own plugin (the profile contract, #598, first gave them a table of their own), so `[lint.okfit]` sets their severity; they were non-configurable before.

## Alternatives rejected

Folding this into core's own `LintCode` table would give it a configurable
severity and would force every other profile, not only `software-project`,
to accept the same one-Project-at-root cardinality rule; P-21 reserves that
fold explicitly as a phase-2 option, not something this phase does.

## Consequences

This repository can never silently end up with zero or two `project.md` files and
still pass `okfit validate` clean; Task S1's scaffold step is the only place
`okf/project.md` is created, and this task's ten Decision concepts live only
under `okf/decisions/`, never at the bundle root, so they never trip
`okfit/project-not-at-root`.
