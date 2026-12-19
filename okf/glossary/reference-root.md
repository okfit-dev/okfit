---
type: Glossary
title: Reference root
description: A name a bundle declares for a repository, and optionally a directory in it, that its concepts refer into as name:path.
tags:
  - architecture
sources:
  - resource: ../../packages/engine/src/config/set.ts
    title: ReferenceRoot and referencesOf.
  - resource: ../../packages/core/src/Reference.ts
    title: Reference.parse.
generated:
  by: okfit/claude-code
  at: 2026-12-19T00:10:03Z
status: draft
x-okfit-integrity:
  generated:
    body: 17c7c06b4a6a79b8
---

# Reference root

A **reference root** is a name a bundle declares under `[references.<name>]` with
a `repo` and an optional `path`, so that `<name>:<path>` in a concept means a
file under that repository (or that directory of it). It is `local` when the
repository is present here, as a declared checkout or as the consumer's own
repository, and its real path stays inside that checkout; otherwise it is not
mounted.

A root is **own** (`ReferenceRoot.own`) when the consumer's own repository names it
and no declared checkout holds the directory it lands in: only the files under an
own root are the consumer's, so the `untracked` check judges them and skips the
rest.

It is not a root in the sense of a project root or a bundle root: those are
directories okfit reads from, and a reference root is a named entry point into
another repository that okfit may read only when it resolved. Nor is it a URL
scheme registered anywhere: the name is a scheme only in the written form, and a
reserved scheme such as `https` cannot be one. It differs from a [checkout](checkout.md)
in who declares it: the bundle declares the root, the consumer declares the
checkout, and okfit joins them by repository identity (see [A reference to another
bundle or to code is name:path](../decisions/named-references.md)).

The read boundary of a reference root is in [A bundle's project root is its own,
and a reference root widens what okfit may read](../decisions/per-bundle-project-root.md).
