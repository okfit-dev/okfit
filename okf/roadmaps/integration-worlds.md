---
type: Roadmap
title: Integration worlds, from okfit's own repository to a city-guide organization
description: "The forward work for the end-state-first work model: an okfit-dev/integration repository whose world branches hold a bundle set and the report okfit is expected to produce, run against by okfit-dev/action's integration tests and the plugin evals. World one is okfit's own repository; a far-future world, open-city, exercises plugin loading, shared facets and document-domain rules."
status: draft
x-okfit-gate: okfit-dev/integration has a world one branch (okfit's own repository) with an expected report, and okfit-dev/action's integration tests run against it and fail on a difference.
stale_after: 2027-02-13T00:00:00Z
tags:
  - architecture
  - testing
  - ci
sources:
  - id: owner-2026-12-13
    resource: conversation with the repository owner, 2026-12-13
    author: human:spencer
    last_modified: "2026-12-13"
generated:
  by: okfit/claude-code
  at: 2026-12-14T00:19:33Z
x-okfit-integrity:
  generated:
    body: f8c5256b502e8c94
---

# Integration worlds, from okfit's own repository to a city-guide organization

## The gate

[Work is planned as slices toward end-state worlds, and every feature is
represented in the fact graph before its logic](../decisions/end-state-first-work-model.md)
makes a world the unit of planning. This roadmap lists the worlds and the steps
before the first one. It sits beside [Several bundles, mounted bundles and
visibility](multi-bundle-sets.md), whose epic is the work the first multi-bundle
worlds will measure.

## Where the worlds live

The `okfit-dev` GitHub organization was created on 2026-12-13 in the savvy-web
enterprise and is managed from savvy-web/infra.[^owner-2026-12-13] It gets
`okfit-dev/integration`, a repository whose branches are worlds. A world is a
bundle set in a given state plus the report okfit is expected to produce on it.
The integration tests of `okfit-dev/action` and the plugin evals run against
these branches, so a difference between the produced and the expected report
fails a test.

## Worlds

### World one: okfit's own repository

Its expected results are known today, so it pins current behaviour first. It is
the cheapest world to build, and it gives the expected-report format its first
user.

### A far-future world: open-city

An organization publishes city travel guides as OKF bundles. One repository
holds `nyc`, `chicago` and `la`, each a bundle with its own `okfit.toml`. A
format plugin declares the types and facets:

- Types: Restaurant, Sightseeing and Hotel.
- Shared facets: neighbourhood and price range.
- Type facets: cuisine (multi-valued), kid-friendly, takeout and alcohol.
- A neighbourhood list that each bundle's config fills, so NYC has no "Foobar".
- Body rules: a Restaurant needs a Description of at least N words; Menu is
  optional; Sightseeing may have "Prepare for Your Trip".

It exercises:

- Plugin loading. Open question: declarative plugins, or code that registers
  checks. Neither is decided.
- Shared facets across bundles of one set.
- Config-filled slots, where the plugin declares a facet and each bundle's
  config supplies its allowed values.
- Plugin rules in the document domain (the body checks above), scoped by type.

## Next steps

1. **The representation pass.** Stub facts and checks, reporting not
   implemented, for markdownlint-style rules, STE, multi-bundle mounts and
   plugin loading.
2. **The expected-report format.** What a world stores as the report okfit
   should produce, and how a run compares to it.
3. **World one.** Build the branch from okfit's own repository and pin today's
   report.

Later worlds are added when a feature's end state needs one; open-city is held
as the far end that tests the design, not as queued work.

[^owner-2026-12-13]: conversation with the repository owner, 2026-12-13
