---
type: Decision
title: A check is declared in core as data with an Effect run, and the engine reruns it by what it read
description: "@okfit/core declares a check as data (id, codes, scope, facts read, kind) with a run that is an Effect. The engine keeps each check's result in memory, reruns a memoized check only when a fact it read changed, and runs an opaque check on full events under its refresh policy. A failed run is one diagnostic and trust in profile code is assumed."
tags:
  - architecture
  - performance
sources:
  - resource: ../../packages/core/src/Check.ts
    title: The contract - Check.make and its refusals, CheckScope, CheckStatus, RefreshPolicy and RefreshAnswer.
  - resource: ../../packages/core/src/Facts.ts
    title: The fact keys a check reads (Document, LinkTargets, Bundle) and their scopes.
  - resource: ../../packages/core/src/CoreChecks.ts
    title: broken-links as the first memoized, per-document check.
  - resource: ../../packages/profiles/src/Provenance.ts
    title: bodyCheck and gitCheck (both memoized), the two checks of generated-at-drift.
  - resource: ../../packages/engine/src/checks/runner.ts
    title: What is due, how a run is stored, how a failure and a throwing refresh policy become diagnostics.
  - resource: ../../packages/engine/src/checks/registry.ts
    title: The registered checks and the producer order that keeps the report in its old order.
  - resource: ../../packages/engine/__test__/checks/refresh.test.ts
    title: Refresh policies, the refresh request, the clock behind a result, and the Check.run span.
  - resource: ../../packages/engine/__test__/checks/runner.test.ts
    title: Which checks rerun for which event.
  - resource: https://github.com/spencerbeggs/okfit/issues/595
    title: The ticket for the check contract and the first facts, under epic 591.
  - resource: https://github.com/spencerbeggs/okfit/issues/591
    title: The engine foundation epic.
generated:
  by: okfit/claude-code
  at: 2026-12-11T19:03:59Z
status: draft
x-okfit-integrity:
  generated:
    body: 645a0b6758686909
---

# A check is declared in core as data with an Effect run, and the engine reruns it by what it read

## Context

The engine ran today's validate sequence as one coarse step: every change
reloaded the whole bundle and linted it again, and two flags
(`skipProvenance`, `skipUntracked`) decided which costly lints a keystroke
skipped. The fact graph ([The fact graph is okfit's own contract over
effect/reactivity](fact-graph-on-effect-reactivity.md)) can rerun only what a
change touched, but a lint that is a function of a whole bundle cannot use it.
Later work (profiles, document shapes, markdown lint, a network check) adds
checks and should not edit a sequence. This Decision records the contract
those checks are written against and the runner that runs them. It covers the
first slice, the contract, the document split and two checks moved out of the
coarse step (tracked by issue 595 under epic 591); the rest of the lints move
later behind the same contract. The split changed one outcome, ruled by Spencer:
the old provenance lint returned nothing at the first concept that needed git
outside a repository and dropped the tier-1 findings it had collected, and the
checks report them.

## Decision

A check is declared in `@okfit/core` (`Check.ts`, `Facts.ts`) and run by the
engine (`packages/engine/src/checks/`). The facts it reads are the parse of
each document, the bundle's link targets and the assembled bundle, which the
engine's `engine/documents.ts` holds as sources (one per file's text, one for
the walk) and facts over them.

- **A check is data and an Effect (Spencer).** It declares its `id`, the
  `codes` it may emit (at least one, each a core code: a namespaced code cannot
  be emitted until `Diagnostic.code` admits one, #598), its report `source`,
  `scope` (`document`, `bundle` or `set`), `status` (`implemented`, `planned`,
  `unavailable`), the facts it `reads` and a `kind`. `run` is an Effect, so its
  failure is typed and it has a span. A planned check never runs. A check may
  emit several codes; `[lint]` stays keyed by code and a check is skipped only
  when every one of its codes is `off`. A diagnostic whose code the check did not
  declare is dropped and replaced by one failure naming the check.
- **The kind is declared, and a memoized check's requirements are typed
  (Spencer).** A `memoized` check runs again only when the revision of a fact it
  read moved, or of the severity of one of its codes. A fact's revision moves
  only when its value changes under its equality, so a reparse that gives an equal
  link graph does not rerun `broken-links`. Every revision comes from one counter
  for the whole graph, so a number is never repeated across the lifetimes of a
  member that was released and built afresh, and a stored result is never served
  for different content. A check that needs raw I/O (`FileSystem`, `Git`,
  `HttpClient`) is `opaque`: the engine cannot see what it reads. `Check.make`
  types a memoized check's requirements down to the services core can name
  (today `Digest`), so a memoized check that requires `FileSystem` or `Git` does
  not compile; it throws on a memoized check that declares `refresh`, a check with
  no code, a namespaced code, and a bundle- or set-scope check that reads a
  document-scope fact. A memoized check must not read `CheckInput.now`: the clock
  is no recorded read, so the result would be reused with a stale clock until the
  clock is a fact (planned for the 2b ports).
- **Trust is assumed (Spencer).** Profile code runs in the okfit process with
  the user's permissions. Limiting what a check may require is for knowing when
  to rerun it, not for containing it; the protection is the checkout trust and
  the switch that disallows profile code, a later piece of work.
- **An opaque check follows its refresh policy (Spencer).** It never runs on an
  `edit` event (a keystroke) and keeps its last result through it. On a `full`
  event (open, save, watched files, every CLI and MCP call) it runs when a
  refresh request asks, when a fact it read moved or it has no result, and then
  by its `refresh` policy: `maxAge` (the result's age at the event's `now`), or
  a synchronous pure `check` over the facts it lists, the age and `now`, which
  answers a boolean or `Check.refresh(reason)` / `Check.reuse(reason)`. A check
  with no policy runs on every full event. The reason is stored with the result.
  A policy that throws reruns the check and adds one diagnostic naming the
  failure, and the result that carries it is owed again on the next full event,
  whatever the policy then answers. A clock behind the result's `ranAt` makes the
  check due, and the policy is not asked.
- **Results stay in memory (Spencer).** Each result is a member of the
  `result` source family, keyed by check id, root and file, and holds the
  diagnostics, the revisions the run read, when it ran and the reason. The
  language server keeps results for its lifetime; the MCP server builds an engine
  per call and keeps none, and the CLI starts empty each run. The key is built so
  it can be persisted, which
  waits for the first network check. A refresh request is an `EngineEvent`
  field (`refresh`) that runs every opaque check again for that one event; the
  language server offers it as `okfit.lsp.refresh` and the MCP `validate_bundle`
  as `refresh: true`, which only marks the run, since the MCP engine holds no
  result. There is no CLI `--refresh` flag until results persist, since a CLI run
  has none to ignore. A newer language-server event does not interrupt a check
  that is running.
- **A failed run is one diagnostic (Spencer).** A check whose run fails, by a
  typed failure or a defect, is stored as one diagnostic that names the check,
  under the first of its codes that is not `off` and at that code's configured
  severity, and the other checks still report. The cause is not lost: it is
  logged as a warning, and the `Check.run` span ends as a failure or a defect.
  A typed git failure in the git provenance check is such a diagnostic, so
  `okfit validate`, the language server and the MCP server report it as a finding
  under `generated-at-drift`, where `okfit lint` (`Provenance.lint`) still fails
  on the same git error; Spencer confirmed the diagnostic direction on
  2026-12-11. A refusal of the repository's git config
  (`RepositoryConfigRefusedError`) is a trust refusal, not a finding, and fails
  the call. A failed result is stored like any other: a memoized check keeps it
  until its reads move, and an opaque one runs again on the next full event.
- **Two checks of one code get distinct ids.** An id is the check's own name
  and equals its code only when it emits one. `generated-at-drift` is two
  checks, `generated-at-drift-body` (tier 1, per document, memoized) and
  `generated-at-drift-git` (tier 2, per document, memoized, `requires: ["git"]`). The
  runner refuses two checks of one id.
- **Outside git, tier-1 provenance findings are reported (Spencer).** This is
  the one named exception to "no lint changes what it reports", and it reaches
  `okfit lint` as well, because `Provenance.lint` is the two checks in sequence.
- **The report keeps its order.** The runner merges check results into the
  coarse lint by the old producer order (`PRODUCER_ORDER`), so the stored parity
  reports are unchanged, and a check's per-document results are ordered by code,
  then file, then registration.

## Alternatives rejected

- **A pure function from read values to diagnostics.** It cannot be
  interrupted, cannot reach git or the disk and cannot fail with a type.
  Outside state would be computed by each front end first and passed in, which
  is what the flags did.
- **Containing profile code.** No sandbox is claimed. A contract that limited
  what a check may require would give a false sense of containment.
- **One branch and one release for the contract and every port (approach A),
  or the document split last (approach C).** Spencer chose two releases along
  the ticket lines: this slice ships the contract with one memoized and one
  opaque check, and the port of the rest follows. Splitting the documents last
  would have shaped the contract around a whole bundle, and nothing would rerun
  per document until the end.
- **`broken-links` as a bundle-scope check.** Its diagnostics carry the
  link's range, so a result kept across an edit that moved a link would be
  stale. It is a document-scope check over that document's links and a narrow
  `LinkTargets` fact, so an edit reruns it for the edited document, and for
  another document only when a path or a heading slug changed.
- **Persisting results now.** Nothing needs them across processes yet.

## Consequences

Each of these is a known edge, stated as the code stands.

- **A kept finding is withheld for a file being edited (Spencer).** An opaque
  check keeps its last result through keystrokes, but on the `edit` tier the
  diagnostics of any file whose parse moved since the result was made are
  withheld until the next full run, so a git finding never sits at a range read
  from older text. A file the keystroke did not touch keeps its findings.
- A run that is owed and not run (an interrupted event) leaves the stored
  result as it was; only completed runs are stored.
- `set` scope exists in the contract only. The runner refuses to register an
  implemented set-scope check.
- A check's span, `Check.run`, carries the check's id, scope and whether a
  refresh asked for the run; it carries no project path
  ([Telemetry export at the three entry points](../interfaces/telemetry.md)).
- The services that answer git and disk reads on demand and cache per revision
  of their own source do not exist yet. Until they do, a check that reads git is
  opaque.
- See [Engine](../modules/engine.md#checks-and-documents) for the runner and
  the documents, and [Core](../modules/core.md#the-check-contract-and-the-split-loader)
  for the contract and the split loader.
