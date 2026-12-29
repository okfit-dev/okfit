---
type: Decision
title: Work is planned as slices toward end-state worlds, and every feature is represented in the fact graph before its logic
description: "okfit plans by designing end states first, as worlds (a bundle set in a given state plus the report okfit should produce on it), registers each feature's facts and checks in the fact graph as stubs before writing its logic, and splits planning so Linear holds the product and GitHub holds the work as slices, not epics. Checks are organized by domain: the agent's world, OKF, okfit and the document."
tags:
  - architecture
  - docs
sources:
  - id: owner-2026-12-13
    resource: conversation with the repository owner, 2026-12-13
    author: human:spencer
    last_modified: "2026-12-13"
generated:
  by: okfit/claude-code
  at: 2026-12-29T00:50:22Z
status: stable
x-okfit-integrity:
  generated:
    body: dd74b615541b4a0d
  verified:
    by: human:spencer
    at: 2026-12-29T14:03:46Z
    content: 244d9ec1fdb43b8b
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
---

# Work is planned as slices toward end-state worlds, and every feature is represented in the fact graph before its logic

## Context

When this was decided okfit had many features ahead: multi-bundle sets, markdownlint-style rules, Betterleaks, a controlled-language grammar for prose (STE) and plugin loading. Mounted bundles and plugins have been built since. Each ends up as facts and checks in the engine's fact graph ([The fact graph is okfit's own contract over effect/reactivity](fact-graph-on-effect-reactivity.md)), read by checks declared as data ([A check is declared in core as data with an Effect run, and the engine reruns it by what it read](engine-check-contract.md)). Planning by feature epics hid how far each epic was from done: an epic names a theme, not an observable end state, so "mostly built" had no measure.[^owner-2026-12-13]

## Decision

Three parts, all ruled by Spencer.[^owner-2026-12-13]

### End states are designed first, as worlds

A world is a branch, `world/<name>`, of the repository `okfit-dev/integration`. It holds
a bundle set in a given state and the report okfit is expected to produce on it.
The gap between the report okfit produces today and the expected one becomes the
tickets. The forward list of worlds is [Integration worlds](../roadmaps/integration-worlds.md).

### Representation comes before logic

A feature's facts and checks are registered in the fact graph before its
business logic. A stub fact stands for what the feature will read, and a check
declares its reads and reports that it is not implemented through check status
reporting (the `planned` status of a check, which never runs). The fact graph is
cheap to change, so its shape may change as a feature is understood; the rule is
only that work always starts from it.

### Planning is split between two tools

- **Linear manages the product.** A world is a Linear project: high-level
  orchestration.
- **GitHub holds the work.** A slice is a milestone and its issues are the
  failing expectations of a world.
- **The roadmap is slices, not epics.** An epic may still group issues, but it
  is not the unit that says how far off an end state is.

### Checks are organized by domain

The domains describe where a check belongs and what it may know:

| Domain | What it covers | What it does not know |
| --- | --- | --- |
| The agent's world | The repository, its config, the local git environment and the mounted bundles | -- |
| OKF | Conformance to the specification only | Integrity, leaks and prose |
| okfit | The config model, `x-okfit-integrity`, trust and vocabulary | -- |
| The document | The markdown body: markdownlint-style rules, STE and section structure | -- |

Rules are scoped to the documents they apply to, and the innermost scope wins. Example: OKF's `index.md` has several H1 headings, so a single-H1 rule is switched off in the OKF index scope even when a user's config enables it. okfit takes those settings from `okfit.toml` and plugins, and reads no `.markdownlint` file. The exact precedence ladder across scopes (a user's config, a bundle's config, a profile, OKF itself) is not decided here; this Decision fixes only that the innermost scope wins.

## Alternatives considered

- **Feature epics as the unit of planning.** Rejected: an epic has no expected
  report to compare against, so its remaining distance cannot be read off.
- **Implementing a feature's logic before its representation.** Rejected: the
  logic then dictates the shape of the facts it reads, and a later feature that
  needs the same facts reshapes them under live code. Representation first
  settles what is read and by whom while the cost of change is lowest.

## Consequences

- The planned markdown check runs the rule set of `@effected/markdown-lint`, the
  effected kit's markdownlint-parity package. When this was decided that package was
  only a reference implementation.
- okfit knows more about each document than markdownlint does: its type, its
  bundle, its scope and its trust state. Rules can therefore be scoped and
  tuned per document, which markdownlint's per-file configuration cannot say.
- A feature's first change is a representation pass (stub facts and checks), and
  its status shows in check status reporting before any logic exists.
- This Decision is a draft: it records the owner's stated direction, and the
  precedence ladder and the format of a world's expected report are open.

[^owner-2026-12-13]: conversation with the repository owner, 2026-12-13
