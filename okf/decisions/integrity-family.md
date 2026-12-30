---
type: Decision
title: Every okfit digest lives in one integrity family, outside the spec's families
description: okfit stores its digests only under a top-level x-okfit-integrity key, so generated and verified stay exactly as OKF defines them and a digest is 16 hex characters of SHA-256.
tags:
  - architecture
  - docs
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-supersedes: profiles-body-sha256-detects-real-drift.md
sources:
  - id: integrity-ts
    resource: ../../packages/core/src/Integrity.ts
x-okfit-integrity:
  generated:
    body: 4cd2917ea65a1bdc
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 177b7a961b1c9a0b
    resources:
      '../../packages/core/src/Integrity.ts': 04f63cbd9f42d973
verified:
  - by: human:spencer
    at: 2026-10-25T18:29:21Z
  - by: human:spencer
    at: 2026-10-31T21:31:20Z
  - by: human:spencer
    at: 2026-11-24T06:53:02Z
  - by: human:spencer
    at: 2026-11-24T22:21:07Z
  - by: human:spencer
    at: 2026-11-25T13:29:38Z
  - by: human:spencer
    at: 2026-11-28T01:57:32Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Every okfit digest lives in one integrity family, outside the spec's families

## Context

[A body digest inside generated](profiles-body-sha256-detects-real-drift.md)
put `body_sha256` inside the spec's `generated` block. It worked, but a
second digest was coming (the content a human verified, see [Verification
binds the content it covered](verification-binds-content.md)), and the
spec's `verified` entry is `{ by, at }` with nothing for a digest to
attach to. Putting okfit's own keys inside `generated` and `verified` would
leave both spec families carrying tooling state.

## Decision

okfit owns one top-level frontmatter key, `x-okfit-integrity`, and is the only
writer of digests into it. The contract is [integrity
frontmatter](../interfaces/integrity-frontmatter.md): `x-okfit-integrity.generated.body`
replaces `generated.body_sha256`, and `x-okfit-integrity.verified` binds one
`verified` entry to a content digest. `generated` and `verified` return to
pure spec shape; OKF v0.3 section 4.1 allows producers to add keys and asks
consumers to preserve them, so the family is conformant. The prefix is explained in
[okfit's keys carry the x-okfit- prefix](okfit-keys-carry-x-okfit-prefix.md).

A digest is the first 16 lowercase hex characters (64 bits) of SHA-256,
computed through core's `Digest` service (`effect/crypto`). Core holds the schema and never
hashes. The old keys, `generated.body_sha256` and Publication
`renders[].body_sha256`, are legacy: `okfit sync` migrates them to
`x-okfit-integrity.generated.body` and `x-okfit-renders[].body` and reports them as
`migrated`.

`x-okfit-integrity` is a separate okfit signal beside the authoritative spec trust
tier, never a replacement for it: the tier comes from the spec's current
verification events (OKF v0.3 section 5.3), integrity from the bound digest.
`okfit sync` stamps `generated.at` as the derived instant (under `--staged`,
the hook's clock), except that it
stamps `min(derived instant, binding.at)` when `x-okfit-integrity.verified` binds the
latest human entry and covers exactly the current content. The binding proves
that content existed at `binding.at`, which makes that instant the content's
last meaningful change (section 5.2), and it keeps a verification current
across the edit, verify, commit sequence. The `[actors].humans` allowlist
does not gate the clamp, and a concept whose body digest is unchanged is
never rewritten, except that a `generated.at` more than five minutes later than
now is re-stamped to now, unless that would make a verification count (see [Generated.at is the author date of the last commit
that changed the body](generated-at-source.md)).
A concept with no `generated.at` has no floor to compare the binding against, so
a hand-written binding that names an old instant and matches the current digest
makes `sync` stamp that old instant. This is accepted: the digest detects
tampering and is not access control, and a hand-written `verified` entry can
already claim any time. The test `clamps a concept with no generated block when
a binding covers the current content` pins it.

## Alternatives rejected

- Keep digests inside `generated` and add a `verified` digest key. This
  mixes tooling state into the two families the spec defines, and an
  unknown key inside `verified` risks failing that family's decode and
  demoting the concept to unverified.
- A sidecar manifest of digests. It conflicts on every parallel branch, the
  reason the superseded Decision already rejected it.
- Full 64-character digests. Length buys no tamper resistance for a signal
  anyone who can edit a body can rewrite; 64 bits makes an accidental
  collision with a concept's own prior digest negligible.

## Consequences

The superseded Decision rejected a namespaced root because it split one
concern across two places. A single `x-okfit-integrity` home for every okfit digest
removes that split, so the rejection no longer applies. A malformed
`x-okfit-integrity` block fails only its own family, never `generated` or
`verified`. Existing `verified` entries have no binding until a human
re-verifies them, so they report as drifted (see [Drift is a signal, not a
gate](drift-is-a-signal.md)). Digests are written single-quoted when they
are all digits or digits-e-digits, because YAML would read them as numbers.
