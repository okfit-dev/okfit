---
type: Decision
title: A file that is not valid UTF-8 is refused by name, never rewritten
description: Every writer that must read a bundle file as text decodes it strictly, so a file that is not valid UTF-8 (a UTF-16 file included) is refused by name with the file unchanged and exit 3, rather than lossily decoded and rewritten.
tags:
  - architecture
  - dx
sources:
  - resource: ../../packages/cli/src/errors.ts
    title: The one-line error and its exit code.
  - resource: ../../packages/engine/src/sync/write.ts
    title: readOptionalOrSkip reads a reserved file strictly and keeps its BOM.
  - resource: ../../packages/engine/src/migrate/fix.ts
    title: The migration read is strict.
generated:
  by: okfit/claude-code
  at: 2026-12-27T15:14:29Z
status: stable
x-okfit-integrity:
  generated:
    body: f7abfe5f2c0685bb
  verified:
    by: human:spencer
    at: 2026-12-27T15:41:36Z
    content: 5f9d99fb6cc2a72f
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
---

# A file that is not valid UTF-8 is refused by name, never rewritten

## Context

OKF bundles are UTF-8 Markdown. The bundle loader reads a file leniently so a
bad file becomes a diagnostic rather than a failed load. A writer that then
reads the same file with a lenient decoder replaces undecodable bytes and writes
the damage back.

## Decision

A writer that reads a file as text decodes it strictly (`AtomicFile.readText`,
which keeps a leading BOM so the write can give it back). A file that is not
valid UTF-8, a UTF-16 file included, fails with a `PlatformError` of reason
`InvalidData` naming the file, and **nothing is written**. The refusal covers
`verify` and `--revoke`, the `sync` generated and publication stamps and its
reserved-file reads, `mv`, and the migration plan. The CLI renders it as one line,
`error: <path> is not valid UTF-8, so it was not read as text and was not
changed`, with exit `3` (see [Exit codes are a fixed six-value total
order](cli-exit-codes.md)); an MCP write tool returns a failure text naming the
file. Only an `InvalidData` failure from `AtomicFile.readText` is claimed, so
another `InvalidData` is not mislabelled. A UTF-16 file never loads as a concept
in the first place, so `verify` reports it as not found.

## Alternatives rejected

Decoding leniently and rewriting would corrupt a file the user can still fix by
hand. Skipping the file silently would hide it from `sync`'s report.

## Consequences

`sync` is not transactional: files it wrote earlier in a run stay written when a
later file is refused. A user fixes the encoding of the named file and runs the
command again.
