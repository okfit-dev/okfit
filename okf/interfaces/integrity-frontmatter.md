---
type: Interface
title: integrity frontmatter family
description: The top-level x-okfit-integrity key okfit writes into a concept, its digest format, and how x-okfit-integrity.verified joins to a verified entry.
x-okfit-kind: config
resource: ../../packages/core/src/Integrity.ts
tags:
  - architecture
  - docs
status: draft
generated:
  by: okfit/claude-code
  at: 2026-12-27T17:08:01Z
sources:
  - id: integrity-ts
    resource: ../../packages/core/src/Integrity.ts
  - id: canonical-ts
    resource: ../../packages/engine/src/provenance/Canonical.ts
  - id: issue-722
    resource: https://github.com/okfit-dev/okfit/issues/722
    title: The key for the digests of cited files.
  - id: cited-files-ts
    resource: ../../packages/engine/src/cited/files.ts
  - id: cited-signal-ts
    resource: ../../packages/engine/src/cited/signal.ts
x-okfit-integrity:
  generated:
    body: a7bf2c5d0bcb49e2
---

# integrity frontmatter family

`x-okfit-integrity` is an okfit-owned top-level key, the only place okfit stores
digests. It is an OKF v0.3 section 4.1 extension key: other tools preserve
it, and it carries the `x-okfit-` prefix that section asks of a producer (see
[okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md)). The rationale is in [Every okfit digest lives in one integrity
family](../decisions/integrity-family.md).

```yaml
x-okfit-integrity:
  generated: { body: 47fef58df84c6eb2 }
  verified: { by: human:spencer, at: 2026-10-10T18:00:00Z, content: 9a1c3f07b2e8d415 }
```

## Keys

- `x-okfit-integrity.generated.body` is the digest of the normalised body as of
  `generated.at`. `okfit sync` writes it, and the `generated-at-drift` lint
  and sync's `unchanged` check read it.
- `x-okfit-integrity.verified` binds one `verified` entry to the content it covered.
  `by` and `at` are the join key into `verified`; `content` is the content
  digest. `okfit verify` and the editor's verify actions write it in the same edit as the entry.
  Only a human's own verification writes it.
- Both keys are optional, and `x-okfit-integrity` is omitted when empty.

## Digests of cited files

```yaml
x-okfit-integrity:
  verified:
    by: human:spencer
    at: 2026-12-20T00:00:00Z
    content: 6eb6fa75b964cf0a
    resources:
      '../../src/limit.ts': 3f1c09ab77d2e415
      'api:src/auth.ts': '1234567890123456'
```

`x-okfit-integrity.verified.resources` maps each cited value, exactly as the concept writes it, to a digest of that file when the human verified the concept. The digest is the first 16 hex characters of SHA-256 over the file's bytes with CRLF folded to LF.

- The key is optional. Without it, or without an entry for a value, nothing was recorded for that file. That is true of every verification made before okfit wrote the key.
- An entry whose digest is unreadable is reported as `value-malformed` and dropped alone. A value that is not a mapping is reported the same way and reads as no entries. Neither voids the verification beside it.
- `okfit sync` leaves the map as it is. Every verification writes the whole map anew, and `okfit verify --revoke` removes it with the slot.

### What is recorded

The values are the concept's `resource` and each `sources[].resource`. Each must name a regular file that lies in the project or in a declared checkout, and in no bundle. A URL, a directory, a glob and a concept are not cited files.

Verifying says of each other file why it was not recorded:

| Reason | Text |
| --- | --- |
| `not-present` | `not present here`: the checkout the name stands for is not mounted |
| `private` | `in a private checkout`: a digest would confirm a guess about a file others may not see. A bundle that is private too records it |
| `missing` | `no such file` |
| `outside-project` | `outside the project`: the path leaves the project, and no reference names where it lands |
| `too-large` | `larger than 1 MiB` |
| `lfs-pointer` | `a Git LFS pointer, not the file it stands for` |
| `not-regular` | `not a regular file`: a named pipe, a socket or a device, which okfit never opens |
| `unreadable` | `could not be read`, or a link out of the checkout |
| `over-limit` | `past the first 64 files the concept cites` |
| `too-long` | `too long a value to record`: more than 500 characters |

### How it is checked

okfit computes a `cited` signal from the map, beside `integrity` and apart from it. The first state of the table that fits wins, from `changed` down. It is computed for a concept whose verification is `current`, and is `none` for any other.

| State | Meaning |
| --- | --- |
| `none` | The concept cites no such file, or its integrity is not `current` |
| `changed` | At least one file has another digest. The `resource-changed` lint names each |
| `not-checked` | None is known to have changed, and at least one is not present or could not be read |
| `not-recorded` | None is known to have changed, and at least one has no recorded digest. A verification that has no map, made before okfit wrote one, reads so as long as one file can be read |
| `unchanged` | Every cited file has the digest it had |

A state never changes the concept's trust tier or its integrity. What it means for a reader is in [the Decision on changed code](../decisions/cited-code-changed-signal.md).

## Digest format

A digest matches `^[0-9a-f]{16}$`: the first 16 lowercase hex characters
(64 bits) of SHA-256, a prefix of the full digest. It is written
single-quoted when it is all digits or digits-e-digits, since YAML would
otherwise read a number. Body input is the body with CRLF and lone CR
folded to LF and trailing whitespace trimmed. Content input is canonical
JSON of the normalised body and the parsed authored frontmatter, with keys
sorted by code point and arrays kept in order, minus `generated`,
`verified`, `x-okfit-integrity`, `stale_after`, `status`, legacy `timestamp` and
each `x-okfit-renders[].body` (see [Verification binds the content it
covered](../decisions/verification-binds-content.md)).

## Currency

A binding reads `current` only while its bound entry is a current verification
event under OKF v0.3 section 5.3: its `at` is equal to or later than
`generated.at`, or the concept has no `generated.at`. Otherwise the drift
reason is `verified-before-change`, evaluated after the `[actors].humans`
allow-list and before the digests are compared. This is okfit's integrity
signal beside the spec's trust tier, which counts current events by the same
rule and which drift never changes.

## Legacy keys and failure behaviour

`generated.body_sha256` and Publication `renders[].body_sha256` are legacy.
Core still decodes the former leniently as a migration fallback; `okfit
sync` rewrites both and reports `migrated`. A bare `integrity` block is okfit's old spelling of the key: `okfit sync` renames it, and `okfit verify` refuses a concept that still carries it. A malformed `x-okfit-integrity` block
yields `family-invalid` for `x-okfit-integrity` only and leaves `generated` and
`verified` intact. A digest is a signal, not tamper resistance.
