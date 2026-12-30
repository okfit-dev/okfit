---
type: Decision
title: Agents submit per task and generated files are regenerated, not merged
description: "Concurrent writers to a knowledge repository are handled by regenerating index.md and log.md rather than merging them, and by agents submitting per task through the flow the knowledge repository declares in [contribute]. okfit bundles submit acts on [contribute]: one pull request in flight per checkout, held while it is queued, and generated files omitted from the carried edits. okfit bundles settle follows each submitted pull request, rebuilds a generated-file collision with no agent and hands a real conflict to the agent; it is built and released (cli 0.21.0)."
tags:
  - architecture
  - dx
sources:
  - resource: ../../packages/core/src/OkfitConfig.ts
    title: "The contribute table: flow, branch, merge, signed, needs_approval."
  - resource: ../../packages/engine/src/sync/run.ts
    title: sync regenerates indexes and logs per bundle.
  - resource: ../../packages/engine/src/submit/run.ts
    title: submitCheckouts, the in-flight rule and its approval exception.
  - resource: ../../packages/engine/src/submit/edits.ts
    title: collectEdits leaves generated files out of the carried edits.
  - resource: https://github.com/okfit-dev/okfit/issues/444
    title: The design questions this Decision answers.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 4108e2d113b2c001
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 10beb0b814b39319
    resources:
      '../../packages/core/src/OkfitConfig.ts': 119d3a6344db113f
      '../../packages/engine/src/sync/run.ts': 8e8412dfa4f4ebe6
      '../../packages/engine/src/submit/run.ts': 5454a7ec741ab3f2
      '../../packages/engine/src/submit/edits.ts': 04fdbed647425787
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Agents submit per task and generated files are regenerated, not merged

## Context

Several agents and people may write to one knowledge repository at once, under
rules that vary by repository: no push to `main`, squash only, a merge queue, signed
commits, approvals for some paths. Two branches that each ran `sync` conflict in
`index.md` and `log.md`.

## Decision

- **Generated files are regenerated, not merged.** `index.md` and `log.md` are
  derived by `okfit sync` and are deterministic, so a conflict confined to them
  is resolved by rebasing and running `sync` again, with no agent involved. That
  is the answer to concurrent writers.
- **Agents submit per task**, at the point the finalize sweep runs today, through
  the flow the knowledge repository declares in its root config under
  `[contribute]`: `flow` (`pull-request` or `push`), `branch` (a pattern with
  `{topic}`), `merge` (`auto-squash`, `squash` or `none`), `signed` and
  `needs_approval` (globs of paths that need a human). The write flow is not
  hard-wired to one repository's rules.
- **Submit and settle are built.** `okfit bundles submit` acts on
  `[contribute]`: it replays the checkout's edits onto the current remote branch
  in a temporary worktree, regenerates and validates there, pushes a new branch,
  opens the pull request and requests the merge the repository names. The flow is
  in [bundles submit](bundles-submit-flow.md). `okfit bundles settle` is the
  tracker, piece 3 of slice 3 in [the multi-bundle
  roadmap](../roadmaps/multi-bundle-sets.md), built and released (cli 0.21.0): it returns the checkout to its followed branch once the pull request
  merged, repairs a generated-file collision by rebuilding the change on the new
  base, regenerating with `sync` and pushing under a lease, re-requests auto-merge
  after a dequeue, hands a real conflict to the agent, and says so when waiting on
  approval. The flow is in [bundles settle](bundles-settle-flow.md).
- **One pull request in flight per checkout.** While a submitted pull request is
  queued or awaiting checks, a later change is held locally (`held`, exit 0) and
  nothing pushes to a queued branch, which would dequeue it. The exception is a
  pull request waiting only on a human approval: the next change goes out as its
  own pull request, unless it touches a path that pull request also touches, when
  it is held.
- **Generated files are omitted from the carried edits.** A change to `index.md`
  or `log.md` inside a bundle root in the agent's edits is not carried; `sync` regenerates them in the
  worktree before the commit, so two checkouts submitting at once never conflict
  on them at the source.
- While a pull request is in flight the checkout sits on its local `okf/local`
  branch, `origin/<branch>` plus one local commit per in-flight change, so the
  agent keeps seeing its own change. The code repository's pin moves only on a
  deliberate bump.

## Alternatives rejected

Merging `index.md` and `log.md` by hand or with a merge driver would hide real
conflicts and reimplement what `sync` computes. One flow hard-wired for every
knowledge repository would not fit a repository that allows a direct push.
Submitting per edit rather than per task would open a pull request for every file.

## Consequences

A checkout stays on `okf/local` until `okfit bundles settle` returns it to its followed
branch, which it does once the pull request has merged; a person who does not run settle
returns it by hand.
The `[contribute]` keys are checked at decode and published in the JSON Schema.
