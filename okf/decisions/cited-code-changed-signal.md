---
type: Decision
title: Code that changed since a concept was verified is its own quiet signal, apart from drift
description: "okfit verify records a digest of each file a concept cites, and a resource-changed finding at info says when one changed since. The concept stays current and is not drifted. The digest ignores CRLF against LF."
tags:
  - architecture
  - compat
sources:
  - resource: ../../packages/core/src/Integrity.ts
    title: ResourceDigests, the reader of the key.
  - resource: ../../packages/engine/src/cited/files.ts
    title: readCited, the one function that recording and checking share.
  - resource: https://github.com/okfit-dev/okfit/issues/722
    title: The design question.
  - resource: https://github.com/okfit-dev/okfit/issues/449
    title: The work this belongs to.
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: 8298e8bebb50ce75
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 207997fece737a70
    resources:
      '../../packages/core/src/Integrity.ts': 04f63cbd9f42d973
      '../../packages/engine/src/cited/files.ts': 5c33ed4a1ab7f895
verified:
  - by: human:spencer
    at: 2026-12-24T02:23:14Z
  - by: human:spencer
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-27T18:21:11Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Code that changed since a concept was verified is its own quiet signal, apart from drift

## Context

A concept can stay word for word the same while the code it describes moves on. okfit noticed when the concept's text changed after a human verified it, and not when the cited code did. [Named references](named-references.md#cited-code) already settled that the record is a content digest per cited file and not a commit id, under `x-okfit-integrity.verified.resources`.

Measured on this repository's bundle on 2026-12-23, 39 of the 60 current verified concepts that cite files cite one that changed since, 31 of them within a day of the verification. The median change touched 5% of the file's lines. The signal is true, but common and often about another part of the file.

## Decision

The maintainer ruled on 2026-12-23:

1. **Its own signal at `info`.** A `resource-changed` finding names the file. The concept's integrity stays `current`, because the text the human verified has not changed.
2. **CRLF is folded to LF before hashing.** Otherwise a checkout with Windows line endings can report every cited file as changed.
3. **The key first, the rest later.** Reading and documenting the key shipped first, because frontmatter keys freeze at 1.0.0. The maintainer has since asked for recording and checking to be built too, and they are.

The approved design also holds these:

- `okfit verify` replaces the whole map each time and says which files it did not record. `okfit verify --all` omits concepts whose cited code changed, so nobody confirms unread code in bulk.
- `okfit verify <id>` and the picker show what changed in the cited code before they ask. A file that changes after it was shown stops the write.
- Only regular files outside every bundle count. URLs, directories, globs and concepts do not.
- No digest is recorded for a file in a private checkout unless the citing bundle is private too, since a digest confirms a guess about the file.
- A file is read as data, up to 1 MiB, inside its own project or checkout, with no git and no code from it. A concept's first 64 cited files are recorded. A file past a limit is a line of `okfit verify`, not a finding.
- A file that cannot be read is `not-checked`. It is never reported as unchanged.
- Verifications made before the key existed stay valid and get no finding. okfit does not fill them in from git history: a machine cannot say what a human saw.

## Alternatives rejected

- **Count it as drift, at `warn`.** It would need the least new surface, but it would add 39 concepts here to the drifted list and make one concept `current` in one checkout and `drifted` in another.
- **Hash the raw bytes.** With this repository's line-ending rules removed, all 198 cited files differed between the two line endings, and none after folding.

## Consequences

- An okfit that knows the key reads it, and an unreadable entry never voids the human's verification beside it. An older okfit ignores the key.
- `okfit validate` reports `resource-changed`, and `okfit query`, `okfit context --trust`, the picker, the MCP tools and the editor's hover show it. [The `cited` signal](../interfaces/integrity-frontmatter.md#digests-of-cited-files) says each state.
- A moved or renamed file reads as missing, not as changed.
- The check runs when a file is opened or saved, not on each keystroke. See [the limits](../limitations/cited-code-changes.md).
