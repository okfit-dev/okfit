---
type: Decision
title: A concept outside the repository is a typed failure
description: Derivation.generatedAt fails with ConceptOutsideRepositoryError when a concept file resolves outside the repository, rather than reporting a provenance reason or a git error.
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: ed3da320005b4ae9
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 6967658d473ce112
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A concept outside the repository is a typed failure

## Context

`Derivation.generatedAt` needs the concept's repository-relative path to ask
git about it. When the file resolves outside the repository through an
escaping symbolic link, or containment cannot be proved (a loop, `EACCES`), there
is no such path, and the old hand-rolled `path.relative` produced a `../`
spelling that surfaced downstream as an opaque `GitCommandError` (#351).

## Decision

The path comes from `relativeWithin(realRoot, file, { missing: "refuse" })`
in `@effected/walker`. On `None`, `Derivation.generatedAt` fails with
`ConceptOutsideRepositoryError({ file, root })`, a member of
`GeneratedAtError`, naming the file. The file is read before containment is
checked, so a missing file or dangling link still fails with a
`PlatformError` `NotFound`. `okfit sync --staged` uses the same helper and
error for its two hand-rolled copies in `packages/engine/src/sync/run.ts`.
`BodyProvenance` is unchanged. Validate and the session revalidate carry
the error through their failure unions.

## Alternatives rejected

A new `uncommitted` reason `outside` would widen `BodyProvenance` for every
consumer to describe a file that is not a repository member at all, and a
body "with no commit yet" is a different fact from "cannot be dated". Reusing
`uncommitted` `untracked` would tell callers the file is merely new, hiding a
containment fault they should fix.

## Consequences

When this Decision was made, a symlinked-out concept stopped `sync`,
`validate` and the LSP revalidate with a message naming the file, where
`--staged` previously skipped such a concept silently. In-repo symbolic links date
identically to their target.

OKF v0.3 §3.2 changed the first half. A concept file that is a symbolic link
out of the bundle root is now never loaded: `Bundle.load` reports the lint
`symlink-escape` (`warn`) and drops the file, so it never reaches
`Derivation.generatedAt` or `sync`, and that route no longer produces
`ConceptOutsideRepositoryError`. `sync` neither stamps nor rewrites such a
file, which an engine test pins.

`ConceptOutsideRepositoryError` still occurs in `sync --staged` when
`log.md` resolves outside the repository: the `log.md` check in
`packages/engine/src/sync/run.ts` still fails with it, and an engine test
(`__test__/sync/run.test.ts`) pins that case. The concept-path guard in the
same function (the check made for each loaded concept) is kept as defensive
code. By reading, it is not reachable through a symbolic link alone: `Bundle.load`
drops an escaping file link, the walker never descends a symlinked
directory, and when the bundle root is itself a symbolic link `git.repoRoot`
resolves it physically. Only a race reaches the guard: a file replaced by a
link between the load and the real-path check. The load's own reads are
confined at the moment of reading (open, resolve, compare identity), so a
file swapped before that read is refused there; the guard stays for the window
between the load and the write. This rests on reading the code, not on a test.
