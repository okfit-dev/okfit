---
type: Decision
title: A verification is bound to the content it covered
description: okfit verify records a digest of the body plus authored frontmatter beside the verified entry, so a later edit is detectable as drift; drift never changes the trust tier, which only the spec's current-event rule moves.
tags:
  - architecture
  - docs
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
sources:
  - id: canonical-ts
    resource: ../../packages/engine/src/provenance/Canonical.ts
x-okfit-integrity:
  generated:
    body: 1280d9f5a412e05f
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 766a9e258bbf5793
    resources:
      '../../packages/engine/src/provenance/Canonical.ts': 5a570c62df340615
verified:
  - by: human:spencer
    at: 2026-10-25T18:29:21Z
  - by: human:spencer
    at: 2026-11-24T06:53:02Z
  - by: human:spencer
    at: 2026-11-24T22:21:07Z
  - by: human:spencer
    at: 2026-11-25T13:30:01Z
  - by: human:spencer
    at: 2026-11-26T03:32:37Z
  - by: human:spencer
    at: 2026-11-28T01:57:32Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-30T01:29:40Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A verification is bound to the content it covered

## Context

OKF v0.2 makes `verified` independent of the content: a `{ by, at }` entry
says someone confirmed the concept, not which text they read. Nothing
noticed when a verified concept changed afterwards, so the software-project
profile told agents never to edit a stable Decision, a rule standing in for
a missing check.

## Decision

Every write of a `verified` entry (`okfit verify`, batch, picker, `stale
--verify`, the language server's code action) also writes
`x-okfit-integrity.verified { by, at, content }` in the same edit; `by` and `at`
join to the entry. `content` is a 16-hex digest of canonical JSON over the
normalized body and the parsed authored frontmatter, minus the bookkeeping
keys `generated`, `verified`, `x-okfit-integrity`, `stale_after`, `status`, legacy
`timestamp` and each `x-okfit-renders[].body` (see
[okfit's keys carry the x-okfit- prefix](okfit-keys-carry-x-okfit-prefix.md)). Parsed rather than source
frontmatter means quoting, key order and newline style never cause drift;
arrays keep their order. The encoder lives in `@okfit/engine`, not core,
because binding content to verification is an okfit opinion the spec does
not hold.

The trust tier is the spec's. Under OKF v0.3 section 5.3 only current
verification events count: an event whose `at` is equal to or later than
`generated.at`, and every event is current when `generated` is absent (§5.3).
okfit reads a `generated` with no `at` the same way. An
earlier event stays in the file as history and counts for nothing, so a
concept edited after its verification reads as a lower tier. That is the
spec's rule, applied to every bundle whatever it declares, and okfit's
integrity signal does not alter it.

Integrity is stricter than the tier. The engine derives whether a binding is
still current from the bound digest, the current content, and whether the
bound entry is itself a current event by section 5.3. It reports drift with
the reasons `content-changed`, `unbound`, `entry-superseded`,
`actor-not-allowed`, `verified-before-change` and `content-unhashable`, through the
`verified-drift` lint and verify's results and envelope; a bound entry dated
before the last change is `verified-before-change`, reported by core's lint
of the same name and not repeated by `verified-drift`. A body edit committed after a verification now reads as
`verified-before-change`, not `content-changed`, because `sync` stamps a later
`generated.at`; `content-changed` therefore covers content that changed while
`generated.at` is still not after the binding, that is, without a later stamp. Machine entries
neither bind nor break a binding. Status changes do not void a verification.

The binding is to content, not to a record of the edits made since, so a concept
put back to exactly the bytes a human verified reads as current again without a
new verification. Moving a concept away and back with `okfit mv` can do this to
a concept that links to it, because `mv` keeps `generated.at` and re-records a
body digest that matched. This is the binding working as intended, since the
human verified exactly those bytes; neither `okfit mv` nor `okfit sync` writes a
verification in either direction.

Because integrity reads `current` only for a current bound entry, the skip
rule follows it: batch, the picker and the language server treat a
concept as already verified only when its binding is current. `okfit verify <id>`
also refuses to write a verification that would not be current (`--at`
before `generated.at`, or a `generated.at` in the future), exit `64`, so it
never records an entry the next read would discard. When `generated.at` is more than five minutes ahead the message says to run `okfit sync`, which re-stamps it to now (commit any edits to it first) unless a verification dated between now and the stamp would then count, in which case the message says sync will not re-stamp it, names that verification and says a human must correct `generated.at` or it; within five minutes it says to check the clock. A selection (a batch, an id list, a picker, `stale --verify`) does not fail on such a concept: it skips it with the reason `not-current` and verifies the rest, so one bad stamp does not block the others, and the pickers leave it out and print one `left out <id>: ...` line per concept (#470); that line, and the `skipped <id>: ...` line of a batch or id list, name the same next step the single-id refusal names for that concept (#504), as human output only (`VerifyBatchEnvelope.skipped[]` stays `{ id, reason }`). The other end of `--at` is refused too: an `--at` more than five minutes later than now (the tolerance core already uses for a future `generated.at`; exactly five minutes is accepted) fails with `VerifySelectionError`, exit `64`, before the config is read (only an explicit `--config` that does not exist is checked first, exit `3`) and before any picker opens, because a verification records when the review happened and one dated ahead of the clock is how the future-stamp states above arise. An `--at` that is not a timestamp is the same usage error, exit `64`, with a message naming the expected form (#513). `okfit sync` keeps the
usual edit, verify, commit sequence current by never stamping a
`generated.at` later than a human verification of exactly the current
content, unless that verification is older than the concept's existing
`generated.at`, as after a revert, in which case it stamps the commit and the
stamp never moves backwards (see [Every okfit digest lives in one integrity
family](integrity-family.md)).

## Alternatives rejected

- Digest the body only. A verified `description` or `resource` could change
  without notice.
- Hash the frontmatter source text. Reformatting would read as a content
  change.
- Change the trust tier on drift. Drift is okfit's signal, so it never
  moves the tier: the spec's own rule does, and only from the specified
  fields (OKF section 11), so drift is reported beside the tier.

## Consequences

Any concept can be edited by anyone; the edit shows as drift until a human
reruns `okfit verify`. A concept whose `generated.at` moved past its
verification also falls a tier, as the spec requires. Every entry written before the binding existed is
`unbound` drift, which surfaces a bundle-wide re-verify sweep. A human
re-verifying a drifted concept on an interactive terminal sees the git diff
since the bound verification first (`--no-diff` skips it), and `okfit verify
--revoke <id>` removes the current actor's own entries. The digest is a
signal, not tamper resistance. The format is in [integrity
frontmatter](../interfaces/integrity-frontmatter.md) and the family's
rationale in [integrity family](integrity-family.md).
