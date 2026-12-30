---
type: Convention
title: No process.cwd() or environment reads in profiles
description: '@okfit/profiles never calls process.cwd() or reads an environment variable; writer and cwd are always explicit arguments.'
status: stable
generated:
  by: human:spencer
  at: 2026-12-30T01:26:44Z
tags:
  - architecture
stale_after: "2026-12-05T00:00:00Z"
x-okfit-integrity:
  generated:
    body: 1dcbc1001a8476b3
---

# No process.cwd() or environment reads in profiles

## Rule

No file under `packages/profiles/src/` calls `process.cwd()` or reads an environment variable. The same holds for `packages/engine/src/`, where `boundaries.test.ts` checks it: `writer` and `cwd` are always explicit arguments to the functions that need them.

## Why

`Derivation`'s `generatedAt`, `humanActorId`, and the rest need a caller-supplied `cwd` and `writer` to stay deterministic and testable against a throwaway git repository in a temp directory. It is the same discipline `@okfit/core` applies to `now`, an explicit argument and never a `Clock` service, extended here to the filesystem and environment axis.

## Scope

Every file under `packages/profiles/src/` and `packages/engine/src/`. It matters most in the engine's `provenance/Derivation.ts` (the facade that needs `writer` and `cwd` to resolve an actor and a body's provenance) and `provenance/GitHistory.ts` (which needs an explicit repository path rather than inferring one from the current directory). Both were in `@okfit/profiles` until that package became the plugin okfit ships alone.

## Where stated

The Rules of `packages/profiles/CLAUDE.md` and of `packages/engine/CLAUDE.md`.
