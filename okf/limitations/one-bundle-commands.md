---
type: Limitation
title: Some commands still need one bundle
description: "An id that several bundles hold (verify <ids>, query get, query neighbors, sync --publication) and a validate --document path that fits several bundles or none ask for --bundle with exit 64; mv moves a concept inside one bundle."
x-okfit-bounds: ../interfaces/cli-commands.md
tags:
  - dx
  - architecture
sources:
  - resource: ../../packages/cli/src/internal/bundle-set.ts
    title: holdingBundle, publicationHolder and documentBundle, the places that ask for --bundle.
  - resource: ../../packages/cli/src/commands/sync.ts
    title: sync --publication resolves the bundle that holds the id.
generated:
  by: okfit/claude-code
  at: 2026-12-22T04:59:14Z
status: draft
x-okfit-integrity:
  generated:
    body: 1dadbaa105f560a0
---

# Some commands still need one bundle

## Condition

A project has more than one present bundle and the user gives a command an id, a path
or a Publication that more than one bundle could hold: `okfit verify <ids>`,
`okfit query get`, `okfit query neighbors`, `okfit sync --publication <id>`, or
`okfit validate --document <path>` for a path that fits several bundles or none. `okfit
mv` moves a concept inside the one bundle its target lies in, refuses a destination in
another, and rewrites references in the other writable bundles.

## Symptom

An ambiguous id is exit `64` with a message that names the bundles that hold it
(`<id> is held by bundles a, b; name one with --bundle`); with `--bundle <name>` it runs.
A target that is a path, or an id only one bundle holds, finds its bundle without the
flag.

## Why it is acceptable, and what would fix it

A concept id is the bundle-relative path and there are no qualified ids, so an id that
two bundles hold does not say which one the person means; guessing would attest or
rewrite in the wrong repository. The commands with no target (`verify`, `stale --verify`,
`validate --fix`, `query browse`) act on every bundle they may act on and need no flag
([A CLI command with no target acts on every bundle it may act
on](../decisions/cli-acts-on-every-writable-bundle.md)). See [okfit
CLI](../interfaces/cli-commands.md) and [the multi-bundle
roadmap](../roadmaps/multi-bundle-sets.md).
