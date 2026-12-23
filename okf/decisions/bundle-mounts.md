---
type: Decision
title: A bundle is a path, and a mount is how it gets there
description: okfit's engine reads a bundle at a path and does not care how the files arrived; a git submodule is the mount okfit creates, an ignored clone serves a private bundle in a public repository, a plain directory works, and a copied snapshot is rejected. Slice 1 reads paths only; slice 2 adds the commands that create and update the mounts.
tags:
  - architecture
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: resolveBundleSet reads each checkout and bundle as a directory; nothing in it fetches or creates one.
  - resource: ../../packages/core/src/OkfitConfig.ts
    title: "The checkouts table: kind accepts submodule, clone or path; submodule and clone are the ones okfit manages."
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
generated:
  by: okfit/claude-code
  at: 2026-11-30T02:54:54Z
status: stable
x-okfit-integrity:
  generated:
    body: 7ca8493a025c324c
  verified:
    by: human:spencer
    at: 2026-12-23T03:55:33Z
    content: 8d9ab68ef4314f52
verified:
  - by: human:spencer
    at: 2026-11-30T20:02:26Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
---

# A bundle is a path, and a mount is how it gets there

## Context

okfit assumed one bundle, committed beside the code. The epic wants a bundle
to live in another repository: for cost (every pull request carries the
knowledge), visibility (a public project cannot keep planning knowledge out
of its repository), and sharing (related repositories each keep a copy). Three
ways to get a bundle into a repository were on the table: a git submodule,
a clone that git ignores, and a copied snapshot.

## Decision

The engine's model is a **bundle at a path**. How the files got there is not
the engine's business, so every way of placing a directory works:

- **A git submodule** is the mount okfit creates by default: plain git
  that people, agents, GitHub and Renovate understand, a full repository at the
  mount so branch, commit and pull request work from inside it, and a pin that
  gives CI a reproducible read.
- **An ignored clone** is the mount for a private bundle in a public
  repository. It leaves no pin and no `.gitmodules` entry naming the private
  repository. It is declared only in the local config file (see [The local
  config file is a project-tier overlay](local-config-file.md)).
- **A plain directory or a hand-made checkout** works because it is also a
  bundle at a path.

A **copied snapshot** (subtree, vendoring) is rejected.

The engine reads paths only. A `[checkouts.<name>]` table states where a
repository is and what kind of mount it is: `kind` is `submodule`, `clone` or
`path` (default `path`). `okfit bundles` (slice 2) lists the checkouts and
`bundles mount`, `bundles update` and `bundles add` create and update the ones
whose `kind` is `submodule` or `clone`; a `path` checkout, such as a vendored
`.repos/` directory another tool owns, is used as found and never written (see
[managed checkouts](managed-checkouts.md) and [mount pins](mount-pins.md)).
Reading git (the `origin` remote of the project root, whether the local config
file is tracked) happens without the network; only `mount`, `update`, `add` and
`bundles --fetch` reach it.

## Alternatives rejected

A copied snapshot puts knowledge back into the code repository's history,
which is what the epic removes: it brings back the cost, the visibility and the
duplication. An ignored clone as the only mount leaves no pin, so CI cannot
reproduce a read, and other tools cannot see the clone. A submodule as the only
mount cannot serve a private bundle in a public repository, because a public
`.gitmodules` names the private repository. Making okfit own all fetch logic
before the model was proved was deferred, not rejected: the path model works
with any mount, so the mounting code can arrive later without changing it.

## Consequences

A repository with the bundles absent still validates: an absent mount is a
note, never an error (see [A missing mount is not mounted, never an
error](missing-mounts.md)). `okfit bundles mount` creates the submodule or the clone, or a person or a script does. A submodule's pin drifts when someone writes to the
mount; the code repository's pin moves only on a deliberate bump.
