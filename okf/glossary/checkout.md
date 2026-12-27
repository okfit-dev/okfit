---
type: Glossary
title: Checkout
description: A repository present at a local path, however it got there; not a git checkout command and not a working-tree switch.
tags:
  - architecture
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: CheckoutEntry and the checkout resolution.
generated:
  by: okfit/claude-code
  at: 2026-12-27T10:46:59Z
status: draft
x-okfit-integrity:
  generated:
    body: 19f3c4c41c6939b4
---

# Checkout

A **checkout** is a repository present at a local path: a knowledge repository
that holds bundles, or a code repository, whose own bundle okfit mounts read-only and whose files bundles refer into. A
`[checkouts.<name>]` table states where it is (`repo`, `path`) and may say how it
is present (`kind`: `submodule`, `clone` or `path`), which bundles to take, what
`access` the bundles get and a `purpose` told to agents. A checkout is `present`
when its directory has entries and `not-mounted` otherwise.

In wider usage "checkout" is the act of `git checkout`, or one working tree of a
repository. Here it is a state of a directory: any repository found at a path
counts, whether a submodule, an ignored clone, a vendored `.repos/` directory or
a plain copy. The table does not claim okfit manages it, and slice 1 never
fetches or switches branches in one.

The mapping from a declared repository to a checkout is what makes a [named
reference](reference-root.md) resolvable (see [A reference to another bundle or
to code is name:path](../decisions/named-references.md)).
