---
type: Limitation
title: Some commands still need one bundle, and sync --publication reads sources from its own bundle only
description: "An id that several bundles hold (verify <ids>, query get, query neighbors), mv, and the --document and --publication ambiguity errors ask for --bundle with exit 64; sync --publication resolves a publication's render sources only inside the bundle that holds it."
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
  at: 2026-12-22T03:32:32Z
status: draft
x-okfit-integrity:
  generated:
    body: 869898952f5e250d
---

# Some commands still need one bundle, and sync --publication reads sources from its own bundle only

## Condition

A project has more than one present bundle and the user gives a command an id, a path
or a Publication that more than one bundle could hold: `okfit verify <ids>`,
`okfit query get`, `okfit query neighbors`, `okfit sync --publication <id>`, or
`okfit validate --document <path>` for a path that fits several bundles or none. `okfit
mv` moves a concept inside the one bundle its target lies in, refuses a destination in
another, and rewrites references in the other writable bundles.
Separately, `sync --publication` renders a publication whose `x-okfit-renders` sources
live in a different bundle than the Publication.

## Symptom

An ambiguous id is exit `64` with a message that names the bundles that hold it
(`<id> is held by bundles a, b; name one with --bundle`); with `--bundle <name>` it runs.
A target that is a path, or an id only one bundle holds, finds its bundle without the
flag. A publication source in another bundle fails `sync --publication` as not found,
because the sources are resolved only inside the holder bundle.

## Why it is acceptable, and what would fix it

A concept id is the bundle-relative path and there are no qualified ids, so an id that
two bundles hold does not say which one the person means; guessing would attest or
rewrite in the wrong repository. The commands with no target (`verify`, `stale --verify`,
`validate --fix`, `query browse`) act on every bundle they may act on and need no flag
([A CLI command with no target acts on every bundle it may act
on](../decisions/cli-acts-on-every-writable-bundle.md)). Resolving a publication's
sources across bundles needs the engine's render-source lookup to take the set; it is a
follow-up on [the multi-bundle roadmap](../roadmaps/multi-bundle-sets.md). See [okfit
CLI](../interfaces/cli-commands.md).
