---
type: Limitation
title: Two narrow interrupt windows in the LSP session registry are documented, not closed
description: An interrupt landing in one of two narrow windows inside the session registry's release and install paths either skips a root's dispose or leaks a built handle's scope; both windows need a fiber interrupted between two effects run back to back, and phase 4's final review accepted them as documented edges rather than fixed.
x-okfit-bounds: ../modules/lsp.md
tags:
  - architecture
sources:
  - id: registry
    resource: ../../packages/lsp/src/session/registry.ts
  - id: roots
    resource: ../../packages/lsp/src/session/roots.ts
generated:
  by: okfit/claude-code
  at: 2026-12-27T01:25:57Z
status: draft
x-okfit-integrity:
  generated:
    body: 383ceace00104628
---

# Two narrow interrupt windows in the LSP session registry are documented, not closed

## Condition

The session registry (`packages/lsp/src/session/registry.ts` and `roots.ts`) has two places where a fiber
interrupt landing between a state transition and the effect that follows
it produces an outcome the registry does not clean up after[^registry][^roots]:

1. **A release's swap-then-dispose gap.** When a bundle root stops being
   served (`dropFolders` removing its last folder, or `moveRoot` when no
   folder serves it any more), one `Ref.modify` removes the root entry from
   state, and only after that `Ref.modify` returns does `disposeEntry` close
   the entry's scope and call `onDispose`. An interrupt between the
   `Ref.modify` returning and `disposeEntry` running leaves the entry's scope
   open and its `onDispose` never called. A change of a root's entry is not
   such a release: it installs a fresh handle around the same scheduler and
   scope and disposes nothing.
2. **A build's make-then-install gap.** `ensure` calls `buildSession` (which
   opens the root's own `Scope` and makes its scheduler in it) before the
   `Ref.modify` that installs the result into `state.roots`. An interrupt
   between `buildSession` returning and the install `Ref.modify` running
   leaves that scope open and unreachable from `state`. A build that loses
   the install race to another one is closed by `discard`; an interrupted
   one is not.

## Symptom

None observed in practice. Each window is the gap between two effects run
back to back with nothing awaited in between, so an interrupt has to land
in exactly that gap. The leaked value is an unclosed `Scope` with no
handle in `state`, or a released root whose `onDispose` did not run.

## Why it is acceptable now

Phase 4's final review weighed the cost of closing either window against a
symptom nothing produces and chose to record the edges here rather than add
the mechanism. Both windows are present in the registry as it is now: window 1
in `moveRoot` and `dropFolders`, window 2 in `ensure`.

## The fix

Window 1: wrap the `Ref.modify` and the `disposeEntry` call in one
`Effect.uninterruptibleMask`, so an interrupt requested during the swap
is honored only after the old entry's dispose has run.

Window 2: track the in-flight built value the same way, and close its scope
in a finalizer when the install did not happen, as `discard` already does for
a build that loses the install race.

## Links

- [LSP](../modules/lsp.md) -- the module this limitation bounds.

[^registry]: `../../packages/lsp/src/session/registry.ts`
[^roots]: `../../packages/lsp/src/session/roots.ts`
