---
type: Decision
title: okfit's own frontmatter keys carry the x-okfit- prefix
description: okfit names its integrity key and the 18 built-in software-project fields x-okfit-<name> in kebab case, as OKF v0.3 section 4.1 asks of a producer's keys, and moves old bundles with okfit sync alone, with no read-both period.
tags:
  - architecture
  - dx
sources:
  - resource: ../../packages/core/src/Integrity.ts
    title: INTEGRITY_KEY, the one place the integrity key is spelled.
  - resource: ../../packages/profiles/src/ProfileKeys.ts
    title: ProfileKeys, the one place each built-in profile field's key is spelled.
  - resource: ../../packages/engine/src/sync/legacyKeys.ts
    title: The only home of the old spellings, read by the sync migration.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: 547c8ec929ce4618
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: b816c150e96c0916
    resources:
      '../../packages/core/src/Integrity.ts': 04f63cbd9f42d973
      '../../packages/profiles/src/ProfileKeys.ts': 9146e3657e0fa476
      '../../packages/engine/src/sync/legacyKeys.ts': 7ca51ca112423dca
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# okfit's own frontmatter keys carry the x-okfit- prefix

## Context

OKF v0.3 section 4.1 lets a producer add keys to a concept, promises that
future OKF versions will not define keys that start with `x-`, and asks
producers to name their own keys `x-<producer>-<name>`. okfit's keys were bare:
`integrity`, plus the 18 fields the software-project profile declares on its
built-in types (`kind`, `layer`, `pins`, `supersedes`, `bounds`, `repository`,
`gate`, `justifies`, `occurred`, `guard`, `audience`, `url`, `links_to`,
`surface`, `renders`, `entry`, `crosses`, `runbooks`). A later OKF version, or
another producer, could claim any of them. okfit is before 1.0.0 and nothing
outside this repository reads these keys, so the cost of moving them is lowest
now.

## Decision

**Every key okfit owns is `x-okfit-<name>`, in kebab case.** `integrity`
becomes `x-okfit-integrity`; each profile field becomes `x-okfit-<field>`, so
`links_to` is `x-okfit-links-to` and never `x-okfit-links_to`. There are two
sources of truth: `INTEGRITY_KEY` in `packages/core/src/Integrity.ts` and
`ProfileKeys` in `packages/profiles/src/ProfileKeys.ts`. The old spellings live
only in `packages/engine/src/sync/legacyKeys.ts`.

**What moves and what does not.** Only `integrity` and the 18 built-in profile
fields move. Fields a user declares in their own config are theirs to name.
Keys nested inside an okfit-owned mapping take no prefix, so a Publication's
entry is `x-okfit-renders[].body`. OKF's own keys do not move (`type`, `title`,
`description`, `resource`, `tags`, `sources`, `generated`, `verified`, `status`,
`stale_after`, `superseded_by`, `timestamp`, `okf_version`, `license`). The
derived signal `integrity: current|drifted|none` that query, MCP and the
editor report keeps its name; it is not a frontmatter key.

**No read-both period and no deprecation lint.** Old spellings are recognized
only by `okfit sync`, which renames the key token in place (quote style,
value, comments and order kept), reports the ids as `migrated`, and does
nothing on a second run. Until it runs, an unmigrated bundle reads as
unverified and its profile fields read as unknown extras.

**When sync renames a profile key.** Only where the merged config declares the
prefixed field for that concept's type, does not declare the bare one, and the
type's `required` list does not name the bare one. A custom type, a
`profile = "none"` project and a user's own bare field (a
`[types.<T>.fields.<k>]` table or a bare `<k>` in the `required` list) are left
alone; the project updates its config by hand, then `okfit sync` renames the
key. Config files are never edited. A concept carrying both spellings is skipped as
`legacy-key-conflict` with nothing written. A legacy key sync cannot rename in
place (a flow-style document, a flow or alias legacy block, an explicit `?`
key, a duplicated key) is skipped as `legacy-key-unsupported`. A key supplied
only through a YAML `<<` merge is not a key okfit reads, so it is left alone.
A concept sync cannot stamp (uncommitted edits, untracked, no `generated`)
still gets its keys renamed and is reported as both migrated and skipped. On
`--staged`, a rename that is the only write to a concept restages the whole
file, so the first commit that touches an unmigrated concept also commits any
unstaged edits to it; run a plain `okfit sync` and commit the key move on its
own before other work.

**validate points at sync.** `okfit validate` prints one `hint:` line on stderr (human format only) when any concept still carries an old key name, counted over the whole bundle even when positional targets narrow the report, because sync renames across the whole bundle. It is not a lint and not a finding, so it never changes the exit code.

**Verification stays refused on a legacy block.** `okfit verify`, the editor's
verify action and the migration `--fix` refuse a concept that still carries
the old integrity block and point at `okfit sync`, so none of them writes a
second block.

**Digests.** `x-okfit-integrity` is excluded from the content digest, and a
bare `integrity` no longer is, so a leftover or foreign `integrity` key counts
as authored content. Renaming `integrity` therefore changes no digest.
Renaming a profile key does change the content digest, because key names are
hashed, so a verified concept that carries one shows `verified-drift` until a
human re-verifies it. No tool rewrites `x-okfit-integrity.verified`. In this
bundle that was 8 concepts.

Decisions written before this one name the keys without the prefix; read them
as `x-okfit-integrity` and `x-okfit-<field>`.

## Alternatives rejected

- **A read-both period with a deprecation lint.** Considered and rejected.
  Nothing outside the repository reads these keys and okfit is before
  1.0.0, so a period of accepting both spellings would be code to maintain for
  no reader; the owner ruled it out.
- **One nested `x-okfit:` mapping.** It would break the flat
  `[types.<Name>.fields.<key>]` model, where a field is a top-level key, and
  the path-field lookup that finds link fields by key.
- **A digest alias that folds `x-okfit-kind` back to `kind`.** It would keep
  the old digests valid at the price of a permanent exception in the digest
  contract.
- **Renaming only `integrity`.** The profile's fields are just as much okfit's
  own keys, and leaving them bare keeps the collision risk.

## Consequences

Every verified concept that carried a profile key lost its current
verification when the keys moved, until its owner re-verifies it: renaming the
profile keys drifted 8 verified concepts in this bundle. Updating the prose
that names the keys meant further concepts had to be re-verified too. Decisions
that record a point in time were left as written. The
contract is in [integrity frontmatter](../interfaces/integrity-frontmatter.md)
and the family's rationale in [Every okfit digest lives in one integrity
family](integrity-family.md).
