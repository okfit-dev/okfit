---
type: Decision
title: Code that changed since a concept was verified is its own quiet signal, apart from drift
description: "okfit verify is to record a digest of each file a concept cites, and a resource-changed finding at info is to say when one changed since. The concept stays current and is not drifted. The digest ignores CRLF against LF. Reading the key ships before 1.0.0; recording and checking come after it."
tags:
  - architecture
  - compat
sources:
  - resource: ../../packages/core/src/Integrity.ts
    title: ResourceDigests, the reader of the key.
  - resource: https://github.com/okfit-dev/okfit/issues/722
    title: The design question.
  - resource: https://github.com/okfit-dev/okfit/issues/449
    title: The work this belongs to.
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-24T00:18:09Z
x-okfit-integrity:
  generated:
    body: 1d75b2bad0097890
  verified:
    by: human:spencer
    at: 2026-12-24T02:23:14Z
    content: 17f7d42d591f45a5
verified:
  - by: human:spencer
    at: 2026-12-24T02:23:14Z
---

# Code that changed since a concept was verified is its own quiet signal, apart from drift

## Context

A concept can stay word for word the same while the code it describes moves on. okfit notices today when the concept's text changed after a human verified it, and not when the cited code did. [Named references](named-references.md#decided-not-built-yet) already settled that the record is a content digest per cited file and not a commit id, under `x-okfit-integrity.verified.resources`.

Measured on this repository's bundle on 2026-12-23, 39 of the 60 current verified concepts that cite files cite one that changed since, 31 of them within a day of the verification. The median change touched 5% of the file's lines. The signal is true, but common and often about another part of the file.

## Decision

The maintainer ruled on 2026-12-23:

1. **Its own signal at `info`.** A `resource-changed` finding names the file. The concept's integrity stays `current`, because the text the human verified has not changed.
2. **CRLF is folded to LF before hashing.** Otherwise a checkout with Windows line endings can report every cited file as changed.
3. **The key first, the rest later.** Reading and documenting the key ship before 1.0.0, because frontmatter keys freeze there. Recording and checking come after 1.0.0.

The approved design also holds these:

- `okfit verify` replaces the whole map each time and says which files it did not record. `okfit verify --all` leaves out concepts whose cited code changed, so nobody confirms unread code in bulk.
- Only regular files outside every bundle count. URLs, directories, globs and concepts do not.
- No digest is recorded for a file in a private checkout unless the citing bundle is private too, since a digest confirms a guess about the file.
- Verifications made before the key existed stay valid and get no finding. okfit does not fill them in from git history: a machine cannot say what a human saw.

## Alternatives rejected

- **Count it as drift, at `warn`.** It would need the least new surface, but it would add 39 concepts here to the drifted list and make one concept `current` in one checkout and `drifted` in another.
- **Hash the raw bytes.** With this repository's line-ending rules removed, all 198 cited files differed between the two line endings, and none after folding.
- **Build all of it now.** Nothing but the key's shape has to be settled before 1.0.0.

## Consequences

- An okfit that knows the key reads it, and an unreadable entry never voids the human's verification beside it. An older okfit ignores the key.
- Nothing writes or checks the digests yet, so no command says that cited code changed.
- A moved or renamed file will read as missing, not as changed.
