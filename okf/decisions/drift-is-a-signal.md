---
type: Decision
title: Verification drift is a signal to weigh, never a gate
description: The verified-drift lint defaults to warn and no default config makes an edit fail CI; users who want enforcement raise the lint level or add their own hooks.
tags:
  - architecture
  - dx
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
sources:
  - id: trust-ts
    resource: ../../packages/engine/src/provenance/Trust.ts
x-okfit-integrity:
  generated:
    body: 93abb5aa7b70af02
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: e16928dbf7eb9640
    resources:
      '../../packages/engine/src/provenance/Trust.ts': fb8ffef0ff20fc8d
verified:
  - by: human:spencer
    at: 2026-10-25T18:29:21Z
  - by: human:spencer
    at: 2026-11-24T06:53:02Z
  - by: human:spencer
    at: 2026-12-30T01:29:40Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Verification drift is a signal to weigh, never a gate

## Context

okfit's job is to tell an agent how much to value each concept while keeping
concepts easy to edit. A rule that forbade editing verified concepts
discouraged the edits that keep a bundle true, and it could not be checked.
[Verification binds the content it
covered](verification-binds-content.md) makes the check possible.

## Decision

Editing a verified concept is allowed for anyone, of any type. The edit
turns the verification drifted; `okfit validate` reports the `verified-drift`
lint at `warn`, carried by `okfit validate` and the MCP `validate_bundle`
tool, beside the trust tier (drift never moves it; only the spec's current-event rule does). The same signal reaches every front end:
`okfit query` filters (`--drifted`, `--stale`, `--verified`,
`--unverified`), `okfit context --trust` counts, the MCP `list_concepts`
filters and `get_concept` fields, the language server's hover, inlay hint
and `Re-verify as <actor>` quick fix, the VS Code drift badge, and a diff
preview in the verify picker. A human reruns `okfit verify` to re-bind.
Deprecate and supersede a Decision only when the choice itself changes.
Staleness (`stale_after`) stays a separate, parallel signal.

Drafts and deprecated concepts are exempt from the lint, because `okfit verify`
refuses them and the warning could never be cleared; their signal still reads
drifted on every other surface.

okfit does not gate: no default makes drift fail CI. A user who wants that
sets `verified_drift = "error"` or writes their own hook.

## Alternatives rejected

- Block edits to verified concepts. Enforcement belongs to the user's
  hooks, not to okfit.
- Make drift an error by default. Every verified concept written before the
  binding existed would fail until a human re-verified the whole bundle.
- Auto-re-verify on edit. Verification records a human confirmation and
  cannot be performed by the editor.

## Consequences

This repository's `.config/okfit.toml` leaves `verified_drift` at its default
`warn`, so a concept edited after its verification warns until a human
reruns `okfit verify`. A verification made before the concept's last change
is a separate report: core's `verified-before-change` lint, because OKF v0.3
section 5.3 stops counting it and the trust tier drops. The lint's contract is in [okfit config file
schema](../interfaces/okfit-config-schema.md).
