---
type: Decision
title: The fact graph is okfit's own contract over effect/reactivity, kept inside one folder
description: "@okfit/engine's fact graph (sources, facts, families, commits, a run log, a snapshot) is okfit's own contract with Effect's unstable effect/reactivity behind it. Four settings are fixed, nothing inside it is an Effect, failures are values, and only src/facts/ may import effect/reactivity."
tags:
  - architecture
  - performance
  - deps
sources:
  - resource: ../../packages/engine/src/facts/FactGraph.ts
    title: The graph, its fixed atom settings, the failure rules and the module-level compute stack.
  - resource: ../../packages/engine/src/facts/errors.ts
    title: FactFailure, FactCycle and FactGraphUsageError with its seven reasons.
  - resource: ../../packages/engine/src/facts/snapshot.ts
    title: The snapshot of the live graph as an Effect Graph.
  - resource: ../../packages/engine/__test__/facts/registryPins.test.ts
    title: One pin per upstream behaviour the contract relies on.
  - resource: ../../packages/engine/__test__/facts/scale.test.ts
    title: The 2,000-source count and the 500-fact chain.
  - resource: ../../packages/engine/__test__/boundaries.test.ts
    title: The fact graph imports nothing but effect, its subpaths and its own files.
  - resource: ../../packages/plugin/__test__/reactivityBoundary.test.ts
    title: The workspace-wide scan that confines effect/reactivity to the fact graph.
  - resource: https://github.com/spencerbeggs/okfit/issues/594
    title: The parent ticket, under epic 591.
  - resource: https://github.com/spencerbeggs/okfit/issues/611
    title: The later port of the fact graph into the effected kit.
generated:
  by: okfit/claude-code
  at: 2026-12-18T22:35:27Z
status: stable
x-okfit-integrity:
  generated:
    body: 6bbbc2175e77373c
  verified:
    by: human:spencer
    at: 2026-12-11T05:46:10Z
    content: fcb2e3a8af7b75a3
verified:
  - by: human:spencer
    at: 2026-12-06T22:28:00Z
  - by: human:spencer
    at: 2026-12-07T19:19:30Z
  - by: human:spencer
    at: 2026-12-08T19:45:45Z
  - by: human:spencer
    at: 2026-12-11T05:46:10Z
---

# The fact graph is okfit's own contract over effect/reactivity, kept inside one folder

## Context

The engine will derive many values from many inputs: a concept's projection,
a summary over all concepts, a check over both. When one input changes, only
the values that read it should be computed again, and a value that comes out
equal should stop the change from travelling further. Effect ships a reactive
registry that does this (`effect/reactivity`: `Atom`, `AtomRegistry`). Upstream
marks that module unstable. okfit needs the behaviour and cannot let an
unstable surface spread through the engine.

## Decision

`packages/engine/src/facts/` holds the fact graph. Its contract is okfit's own:
named sources, facts computed from them, families of facts keyed by a string,
families of sources keyed by a string, a revision for every node, commits that set
sources, a run log of what was computed, and a snapshot. Effect's
`Atom` and `AtomRegistry` sit behind that contract and nothing else sees them.
The module is internal: `src/index.ts` exports nothing from it, and only the
engine in `src/engine/` uses it. It moves to the kit later (spencerbeggs/okfit#611, upstream
spencerbeggs/effected#1586). The parent ticket is spencerbeggs/okfit#594, under
the epic spencerbeggs/okfit#591.

- **Four settings are fixed, not options.** Plain facts are `keepAlive`.
  Facts compare with `Equal.equals` unless a node gives its own test; an atom's
  own default is `Object.is`. Every commit runs inside `Atom.batch`. A source
  and a family member are not `keepAlive` and are held with `registry.mount`,
  a member until `family.remove` and a source until `removeSource`. Outside
  these, early cutoff or the memo is lost and nothing reports it, so the
  contract does not let a caller choose otherwise.
- **No Effect runs inside the graph.** Every compute, commit and read is
  synchronous. An effectful step runs outside the graph and its result is
  committed as a source.
- **Failures are values.** `get` returns a `Result`. A compute that throws,
  reads a failed fact, or closes a cycle yields a `FactFailure` that names the
  root fact. A commit never throws because a compute did. The next commit that
  changes what the fact read recovers it.
- **A loop is detected however it arises.** Facts that read each other on their
  first computation are caught by the compute stack. A commit can also create a
  loop between facts that are already memoized, and the stack never holds that
  one. For it, a fact that reads a computed fact over an edge the registry does
  not hold yet walks up that fact's dependency edges, and fails with a
  `FactCycle` when the walk reaches the reader. The walk runs only when the
  reader has dependents, and it runs after the read, which records the edge. It
  also runs when the read finds an ordinary failure, so a loop that closes
  through a fact that is failing is a cycle failure and not that fact's error.
  A loop whose values converge is caught the same way. Two cycle failures
  compare equal, so facts that chase each other round a loop settle, and a fact
  that is failed with a cycle and has dependents looks again at every read. The
  `fact` and `path` of a cycle failure can therefore be stale: they name a loop
  the fact was found in, possibly an earlier one, and are diagnostic only.
- **A hard bound ends a loop that detection misses.** Each fact computes at most
  `MAX_RECOMPUTES` (64) times inside one outermost `get`, `commit` or
  `family.get`, and again in the settle that follows. Past that it does not run
  its function and fails with a `FactCycle` whose path is its own name, which
  equality then absorbs. It is a safety net, not the detection mechanism, and
  termination does not depend on the order the registry rebuilds in. The most
  runs of one fact seen in a commit is 4, which the fuzz asserts. A fact the
  bound tripped is a closer like any other: the settle evaluates it again with a
  fresh count, so it reads what it reads and a change to any of that recovers
  it. One commit that breaks the loop is enough. A fact that trips inside the
  settle itself is not collected again, and may then hold no dependencies and
  stay failed.
- **The walk is cheap in a healthy graph.** An edge the registry already holds,
  a first computation and a fact nothing reads never walk, so a commit over
  2,000 sources and a cold 500-deep chain walk nothing. A loop that persists
  costs one walk per successful read by each looped fact that has dependents; a
  looped fact nothing reads walks nothing. The worst case in a healthy graph is
  one pass over a large aggregate's inputs when a new edge is added onto it,
  which `scale.test.ts` counts at 2,001 visits for 2,000 inputs. The walk reads
  the registry's public node fields (`parents`, `children`, `currentState()`),
  which `registryPins.test.ts` pins.
- **A cycle recovers when it is broken.** A fact that closes a cycle has no
  dependency on the fact it tried to read. Once the outermost `get`, `commit` or
  `family.get` has unwound, each such fact is evaluated again, each in its own
  batch, now reading the memoized target. One batch for all of them would
  rebuild one closer inside another's build, with its target still on the stack,
  and that closer would record no dependency. A later change to anything the loop read
  then recovers it. The closing fact appears twice in the run log of the call
  that found a loop through the stack, and three times in the commit that
  created a loop between memoized facts. A fact that reads itself is not
  evaluated again.
- **A user `equals` that throws counts as "not equal".** The new value
  propagates, the cutoff for that step is lost, and the error is dropped. A
  commit never throws because of it. A family's `build` runs outside any
  compute, and a throw from it does not escape `family.get`: the member is made
  with a compute that rethrows it, so it fails as a `FactFailure` with the
  family's name, the member's key and the thrown value as its cause. That
  failure is permanent for the key: `build` is not called again, and the member
  stays failed until `remove(key)` drops it.
- **A failure the graph raised inside a compute wins over the return value.** A
  fact that read a failed fact stays failed even when its compute catches the
  throw, because the failure is recorded on the compute's frame. The same holds
  for a cycle and for a usage error raised inside the compute.
- **Usage errors are thrown outside a compute.** `FactGraphUsageError` has five
  reasons: `duplicate-name`, `nested-commit`, `get-inside-compute`,
  `foreign-node` and `disposed`. Inside a compute the same error becomes the
  computing fact's failure.
- **Calls that read without a dependency are refused inside a compute.**
  `current`, `revision`, `family.keys`, `family.peek` and `takeLog` fail as
  `get-inside-compute`. The first four would let the fact be memoized stale,
  because nothing records what it read, and `takeLog` would erase the run log of
  a running commit. Membership a fact needs must come from a source.
  `dispose` is refused inside a compute or a commit as `nested-commit`.
- **The compute stack and the commit flag are shared by every graph in the
  process.** They are module-level because `Atom.batch` state is shared by every
  registry. A commit, or a `get`, on one graph from inside another graph's
  compute is refused.
- **A source family holds sources keyed by a string.** `sourceFamily(name,
  initial)` has `get(key)`, `peek(key)`, `remove(key)` and `keys()`. A member is
  a source named `name[key]`, made on first use with `initial(key)`, so a keyed
  set of inputs (one text per document, one stored result per check and
  document) is a family and not a registered name per key. A member is set by `commit`, read by
  `read` and released by `removeSource`; `remove(key)` is `removeSource` on the
  member, with its refusals. Reading an existing member is allowed inside a
  compute, which records the dependency; making one there is refused
  (`get-inside-compute`), because a fact would depend on a source that did not
  exist when its inputs were declared. `peek(key)` answers the member or
  `undefined` and creates nothing, so asking whether a key exists never makes it:
  `get` is for a caller that wants the member, `peek` for one that only asks.
  `keys()` and `peek` are refused inside a compute like `family.keys`.
  Releasing a member also releases the family members of facts that read only
  it, as `removeSource` does for a plain source.
- **A fact has a revision.** `revision(node)` answers a source's, which moves
  with each write that changes its value, and a fact's: `0` until it first
  computes, then one more each time a compute's result is not equal to the one
  before it under the fact's equality, which is the same test that decides
  whether dependents are told. A recompute that gives an equal value, or fails
  again with the very same failure, leaves it. That is what lets a reader record
  the revisions of what it read and rerun only when one moved, as the check
  runner does ([A check is declared in core as data with an Effect run, and the
  engine reruns it by what it read](engine-check-contract.md)).
- **Families.** `family.get(key)` is allowed inside a compute of its own graph
  and may create a member there. From inside another graph's compute it is
  refused as `get-inside-compute`. `family.remove` inside a compute is refused as `nested-commit`.
  `family.peek(key)` answers the member or `undefined` without creating or
  building one, and is refused inside a compute. A family's name shares the one
  namespace of sources and facts.
- **A source can be released.** `removeSource` drops a source and every family
  member that reads only it, directly or through other released members; the
  registry drops their nodes on its next scheduler turn and the source's name is
  free again. Any later read of the source, or of a member released with it, is
  a defect (`removed`) that names it. A plain fact, or a member that reads
  another node too, cannot be released with the source, and the call is refused
  (`source-in-use`) before anything is removed. The engine uses it for what no
  workspace folder reaches: a removed folder, a root no folder reaches and no pin
  holds, and a config file that left the record. A root a pin holds keeps its
  sources, and open documents are not part of a root, so they are kept.
- **Only `src/facts/` imports `effect/reactivity`.** A scan over every
  workspace member's `src/` in `@okfit/plugin`'s tests enforces it, with
  `scratchpad` left out as the probe workspace. The folder itself imports only
  `effect`, its subpaths and its own files. The engine's `boundaries.test.ts`
  collects every import specifier in the folder and requires each to be
  `effect`, to start with `effect/`, or to start with `./` and hold no `..`. A
  control shows that a third-party specifier is flagged. `registryPins.test.ts` pins each upstream
  behaviour the contract relies on, so an Effect upgrade that changes one fails
  there by name.

## Alternatives rejected

- **A hand-rolled graph.** It would take about 500 lines, and every semantic
  and every bug would be okfit's own. Effect already tracks reads, batches
  commits and cuts off equal values, and a probe showed it does so for okfit's
  needs. The contract keeps this open: if the registry's semantics stop fitting,
  a hand-rolled core can replace it behind the same contract.
- **Atoms used directly from engine code.** An API built for user interfaces,
  and unstable, would reach every source and check, and any caller that forgot
  one of the four settings would lose cutoff or the memo with nothing to say so.
- **A kit package first.** The first slice must not wait on a cross-repository
  loop. The fact graph is a folder in the engine now, and the port is the later
  ticket above.

## Consequences

Each of these is a known edge, stated as the code stands.

- The registry computes a family member as soon as the family retains it, so a
  first `family.get` appears in the run log.
- A removed family member leaves the registry on its next scheduler turn, so a
  snapshot taken at once can still show it.
- A removed member that a reader still holds lives on beside the re-created one
  under the same label until the reader recomputes and the registry's next
  scheduler turn, so the run log and a snapshot can show two entries for one
  `(name, key)`.
- A cycle's path names facts by name, and a family member as `name[key]`, so a
  loop through two members of one family reads `m[1]`, `m[2]`, `m[1]`. The
  path of a fact the bound stopped is its own label. The failure's own `key`
  still carries the member's key.
- A cold first read of a long chain ends as a `FactFailure` whose cause is a
  `RangeError` (stack overflow). The limit is on the order of 1,000 facts and
  varies with stack size and JIT state: cold runs measured between about 900 and
  1,300. The failure is memoized until a source the chain read changes. There is
  no depth guard. okfit's chains are a handful of facts deep, and
  `scale.test.ts` exercises 500.
- Measured, by count: with 2,000 sources and one family member per source, a
  commit that changes one projected value recomputes exactly 2 facts, the member
  and the summary over all of them (`scale.test.ts`).
- Effect 4.2.1 adds `AtomRegistry.has` and changes nothing the contract relies
  on. After any Effect bump, run the pins.
- The module is internal, so its shape can change until the kit port.
