---
type: Decision
title: The fact graph is the kit's @effected/facts, a contract over effect/reactivity
description: "@okfit/engine runs its fact graph (sources, facts, families, commits, a run log, a snapshot) on the kit package @effected/facts, a contract over Effect's unstable effect/reactivity. Nothing inside it is an Effect, failures are values, and no file in this workspace imports effect/reactivity."
tags:
  - architecture
  - performance
  - deps
sources:
  - resource: ../../packages/engine/src/engine/Engine.ts
    title: The engine builds one graph with FactGraph.make and disposes it with its scope.
  - resource: ../../packages/engine/__test__/boundaries.test.ts
    title: The engine's barrel names nothing from the fact graph.
  - resource: ../../packages/plugin/__test__/reactivityBoundary.test.ts
    title: The workspace-wide scan that no src/ or __test__/ imports effect/reactivity.
  - resource: https://github.com/spencerbeggs/effected/issues/1586
    title: The kit ticket that made the graph a package.
  - resource: https://github.com/okfit-dev/okfit/issues/594
    title: The parent ticket, under epic 591, that built the graph inside the engine.
  - resource: https://github.com/okfit-dev/okfit/issues/611
    title: The port of the fact graph into the effected kit.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: cbbb3d8f567761c9
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 0c94e8c262d1c647
    resources:
      '../../packages/engine/src/engine/Engine.ts': 099a2d1358ad6cc9
      '../../packages/engine/__test__/boundaries.test.ts': 72fd2d9ccee0b162
      '../../packages/plugin/__test__/reactivityBoundary.test.ts': 7584f997f9719910
verified:
  - by: human:spencer
    at: 2026-12-06T22:28:00Z
  - by: human:spencer
    at: 2026-12-07T19:19:30Z
  - by: human:spencer
    at: 2026-12-08T19:45:45Z
  - by: human:spencer
    at: 2026-12-11T05:46:10Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# The fact graph is the kit's @effected/facts, a contract over effect/reactivity

## Context

The engine will derive many values from many inputs: a concept's projection,
a summary over all concepts, a check over both. When one input changes, only
the values that read it should be computed again, and a value that comes out
equal should stop the change from travelling further. Effect ships a reactive
registry that does this (`effect/reactivity`: `Atom`, `AtomRegistry`). Upstream
marks that module unstable. okfit needs the behavior and cannot let an
unstable surface spread through the engine.

The graph was first written inside `@okfit/engine` (`src/facts/`), so that the
first engine slice did not wait on a cross-repository loop. It knew nothing of
markdown or OKF, and it moved to the kit as `@effected/facts`
(spencerbeggs/effected#1586, okfit-dev/okfit#611). The engine now imports it
from there and carries no fact-graph code of its own.

## Decision

`@okfit/engine` builds its graph with `FactGraph.make()` from `@effected/facts`
and uses nothing else of Effect's reactivity. The contract is the package's:
named sources, facts computed from them, families of facts and of sources keyed
by a string, a revision for every node, commits that set sources, a run log of
what was computed, and a snapshot. The package's own README and tests are the
reference for how it behaves; this Decision records what okfit relies on and
the rules okfit adds.

- **Four settings are fixed, not options.** Plain facts are `keepAlive`. Facts
  compare with `Equal.equals` unless a node gives its own test. Every commit
  runs in one batch. A source and a family member are held until `removeSource`
  or `family.remove`. Outside these, early cutoff or the memo is lost and
  nothing reports it, so the contract does not let a caller choose otherwise.
  `make()` takes no options.
- **No Effect runs inside the graph.** Every compute, commit and read is
  synchronous. An effectful step runs outside the graph and its result is
  committed as a source.
- **Failures are values.** `get` returns a `Result`. A compute that throws,
  reads a failed fact, or closes a cycle yields a `FactFailure` naming the root
  fact. A commit never throws because a compute did. The next commit that
  changes what the fact read recovers it. A cycle is a `FactCycle`, however it
  forms.
- **A `read` works only while its own compute runs.** Calling it after the
  compute returned, or from inside another fact's compute, is refused
  (`read-outside-compute`) and fails the fact. A compute of okfit's keeps
  nothing from its `read` argument.
- **A read that records no dependency is refused inside a compute.**
  `current`, `revision`, `family.keys`, `family.peek` and `takeLog` fail as
  `get-inside-compute`, because the fact would be memoized stale. Membership a
  fact needs must come from a source. `family.peek` answers an `Option` of the
  member and creates nothing, so asking whether a key exists never makes it:
  `get` is for a caller that wants the member, `peek` for one that only asks.
- **The engine owns when a member lives.** A family member and a source family
  member are released by `family.remove` and `removeSource`, which the engine
  calls for what no workspace folder reaches: a removed folder, a root no folder
  reaches and no pin holds, and a config file that left the record. A root a pin
  holds keeps its sources, and open documents are not part of a root, so they are
  kept. `removeSource` refuses (`source-in-use`) and removes nothing while a
  fact that is not a member of a released family still reads the source, and
  while a family member that reads another node too still reads it.
- **A fact has a revision.** A source's moves with each write that changes it,
  a fact's only when its result is not equal to the one before, from one counter
  for the graph. That is what lets a reader record the revisions of what it read
  and rerun only when one moved, as the check runner does ([A check is declared
  in core as data with an Effect run, and the engine reruns it by what it
  read](engine-check-contract.md)).
- **The graph is internal.** `src/index.ts` names nothing from the package, the
  public `Engine` has no `snapshot` and its `dispatch` answers no `recomputed`,
  and `@okfit/engine`'s boundary test reads the built entry for the package's specifier
  and for any type of the graph.
- **No file in this workspace imports `effect/reactivity`.** The scan over every
  member's `src/` and `__test__/` in `@okfit/plugin`'s tests enforces it, with `scratchpad` omitted
  as the probe workspace. The package, not okfit, carries the pins on what
  the registry does (`registryPins.test.ts` in the kit), so an Effect upgrade
  that changes one fails there by name. The package's peer range is `~4.2.0`, so
  a move of `effect` past it shows as a peer warning here first.

## Alternatives rejected

- **A hand-rolled graph.** It would take about 500 lines, and every semantic
  and every bug would be okfit's own. Effect already tracks reads, batches
  commits and cuts off equal values, and a probe showed it does so for okfit's
  needs.
- **Atoms used directly from engine code.** An API built for user interfaces,
  and unstable, would reach every source and check, and any caller that forgot
  one of the settings would lose cutoff or the memo with nothing to say so.
- **Keeping okfit's own copy beside the kit's.** Five bugs, reproduced here
  against okfit's module, would stay in okfit (family members that read each other
  leaked after `remove`, `removeSource` refused a loop of members that read only
  that source, a borrowed `read` left a stale value, a `build` that asked for its
  own key left a member nothing could release, and a removed member still ran
  before the next scheduler turn), and every fix would be made twice.

## Consequences

Each of these is a known edge of the package, checked against okfit's real graph.

- The registry computes a family member as soon as the family retains it, so a
  first `family.get` appears in the run log.
- A removed family member leaves the registry on its next scheduler turn, so a
  snapshot taken at once can still show it.
- A cold first read of a long chain nests one call per fact and can end as a
  `FactFailure` whose cause is a `RangeError` (stack overflow) at about 1,000
  uncomputed facts. A fact that reads a long chain from its far end reruns
  about once per link, up to the package's bound of 64 runs in one call. The
  longest chain in okfit's graph over this repository's own `okf/` bundle was
  of single-digit depth at the time of the port, so neither bites.
- The compute stack and the commit flag are shared by every graph in the
  process, because the batch under the registry is. A commit, or a `get`, on one
  graph from inside another graph's compute is refused. It matters to the
  language server and to any test that builds many graphs: one graph's compute
  must never reach for another's.
- The package's `commit` waits for any `Atom.batch` of the caller's own. okfit
  opens none, and a commit inside a compute is refused.
- The package is unstable, as the module under it is, and ships in `0.x`, so
  the release step must pin it exactly: `@okfit/engine` depends on it as
  `catalog:effected:exact`, once the kit's catalog serves it. The workspace
  guard `packages/plugin/__test__/toolKitPins.test.ts` enforces that for every
  kit runtime dependency of a tool package.
- The internals okfit's copy exposed for its own tests, `walkStats`,
  `MakeOptions` (`loopWalk`) and `MAX_RECOMPUTES`, are not part of the package's
  surface. The engine never used them, and the cost-of-detection and
  recompute-bound tests live in the package.
