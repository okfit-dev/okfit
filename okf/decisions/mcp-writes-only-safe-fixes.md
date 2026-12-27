---
type: Decision
title: The MCP server writes through one tool per kind of change, and only changes okfit can work out by itself
description: "okfit-mcp keeps its other tools read-only and has three that write, apply_migration_fixes, apply_lint_fixes and apply_generated_stamps, one per kind of change, each limited to changes that take no judgement; none writes verified, a recorded verification or the config, only apply_generated_stamps writes generated.at, each names the verified concepts it changed, and a link swapped in between the last check and the rename can still race."
tags:
  - architecture
  - security
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-27T15:14:29Z
sources:
  - resource: ../../packages/mcp/src/tools/applyMigrationFixes.ts
    title: The tool, its annotations, the semaphore and the refusals.
  - resource: ../../packages/mcp/src/tools/applyLintFixes.ts
    title: The tool for the safe lint fixes.
  - resource: ../../packages/mcp/src/tools/applyGeneratedStamps.ts
    title: The tool for the generated stamps.
  - resource: ../../packages/engine/src/sync/stamp.ts
    title: The sync of the named concepts alone, which that tool runs.
  - resource: https://github.com/okfit-dev/okfit/issues/724
    title: The ruling that allowed more write tools, and its guards.
  - resource: ../../packages/mcp/src/server.ts
    title: SERVER_INSTRUCTIONS, the text served to clients.
  - resource: ../../packages/engine/src/migrate/fix.ts
    title: The two fixes, the refusals and the body-digest re-record.
  - resource: https://github.com/spencerbeggs/effected/issues/1452
    title: The kit gap that leaves the check-to-rename window open.
x-okfit-integrity:
  generated:
    body: 5e6ffd31954ceb4c
  verified:
    by: human:spencer
    at: 2026-12-27T15:41:36Z
    content: c5bf1bee72a2a089
verified:
  - by: human:spencer
    at: 2026-11-28T19:32:11Z
  - by: human:spencer
    at: 2026-11-28T19:47:25Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
---

# The MCP server writes through one tool per kind of change, and only changes okfit can work out by itself

## Context

The MCP server used to promise that every tool was read-only. An agent
without a shell (a hosted agent, an editor that only speaks MCP) could read
the OKF 0.3 migration report through `validate_bundle`, but could not apply
the two edits that [the migration report](migration-is-a-report.md) treats
as safe: declaring `okf_version` and rooting a path that resolves only from
the bundle root. The owner ruled that the server gains a write tool for
exactly those two, which ends the "every tool is read-only" promise.

On 2026-12-23 the owner ruled that the server may have more write tools, under the one rule and the guards that open the Decision below. The ruling allows two kinds of change beside the migration: the safe lint fixes, and refreshing the `generated` stamp of named concepts, which an agent without a shell could not do after an edit.

## Decision

**A write tool makes only a change okfit can work out by itself.** No judgement is involved in it. Every write tool offers a dry run, refuses a read-only bundle, stays inside the bundle or the files `[markdown] files` names, never touches `verified` or the config, and lists the verified concepts it changed so that a human can verify them again.

**One tool per kind of change,** not one generic tool, so a client can allow each separately. There are three: `apply_migration_fixes`, which the rest of this section describes, `apply_lint_fixes` and `apply_generated_stamps`.

**`apply_lint_fixes` writes what `okfit lint --fix` writes,** through [the same planner and the same writer](fixes-on-diagnostics.md): the safe fixes of what is found, never a suggestion. It acts on one bundle, the project's own by default, or with `outside: true` on [the files outside every bundle](repository-scope.md) that `[markdown] files` names. `files` and `codes` narrow it, and one that names nothing is refused before anything is written. A write into a read-only bundle is answered as data, `BundleReadOnly`, since the caller can still ask for the plan. A lint fix is an ordinary edit, so it records no digest again, and a fix from a profile's check that would change `verified`, `generated` or a recorded digest is refused. It runs under the same semaphore as the migration's tool.

**`apply_generated_stamps` writes what `okfit sync --only generated` writes,** for the concepts `ids` names and no other. It runs sync's own plan and write, so the two cannot differ:

- `generated.at` is derived from git, and the body's digest is recorded beside it. The tool takes no time and no actor from the caller, because either would be a claim and not something okfit worked out.
- A concept whose edit is not committed is refused as data (`dirty` or `untracked`), as [sync skips it](uncommitted-provenance.md). The one place where the clock may stand in for the commit is [the pre-commit hook](sync-staged-stamps.md), and an MCP call is not one. So the order for an agent is edit, commit, stamp.
- A concept with no `generated` block gets one with `actors.agent` as its author, and is refused as data (`generated-missing`) when no agent is configured. An existing block keeps its author.
- A concept whose stamp is already of its text is `unchanged`, so a second call writes nothing.
- An id that names no concept refuses the whole call as data, before anything is written.
- `drifts` names the verified concepts it wrote whose verification does not hold for them. It writes one file at a time under the shared semaphore; a file that changed since the plan is refused as data and the others are written.

**A separate tool, `apply_migration_fixes`, not a `fix` flag on
`validate_bundle`.** A tool that only reads keeps its read-only annotation, so
a client can allow it without asking. `validate_bundle` gains an optional
`target` (only `"0.3"`) that adds the `migrate` diagnostics and never moves
`exit_code`; `apply_migration_fixes` is the one that writes the migration's fixes. The
intended order is `validate_bundle` with `target`, then
`apply_migration_fixes` with `dry_run: true`, then the real call.

**What the tool takes.** `target` (required, only `"0.3"`), `files` (concept
ids or project-relative paths, default the whole bundle), `only` (a subset of
`okf-version` and `root-relative-path`, default both) and `dry_run` (default
`false`). It has no `documents` overlay and no `now` input: the fixes are
planned over disk only, as the CLI refuses `--fix` with `--document`.

**What it answers.** The CLI's `fixes` object in `structuredContent`:
`applied`, `refused`, `drifts` and `dry_run`, beside `root` and `target`. A
fix the engine refuses (the version hold while a root-only reference
remains, a concept whose computation would be lost, a file that links out of
the bundle, a file that is itself a link, a file changed while it was loaded or since the plan was made) is data in `refused`, never
an `isError`, so an agent can branch on it. A target that names no file, a
failure while planning (nothing was written) and a write that fails partway
are declared refusals with a remediation hint; the write failure's message
names the files already written, because nothing is rolled back. The message
ends with a period, so the remediation hint that follows reads as its own
sentence.

**Guards of `apply_migration_fixes`.**

- It writes only the two fixes, and only inside the bundle root.
- Nothing is ever written through a link, even one that stays inside the bundle.
  A link loads as its own concept, and its links resolve from the link's
  directory, so it can carry findings its target does not have; rewriting
  through it would change what the target's links mean. A file whose real path
  is not its bundle path is refused (as data, with the file it points to) at
  plan time and again just before its write, and the link's unfixed
  reference still holds the version fix. The fix belongs to the file the link
  points to, which is planned under its own path.
- With `dry_run: true` it writes nothing and returns the same plan.
- It will not overwrite an edit made since the bundle loaded: just before each
  write it re-reads the file, confined, and refuses the fix (as data) when the
  file no longer holds the text the fix was built from. A refusal there also
  withholds the version fix, which is always written last.
- It never writes `generated.at`, `verified`, `x-okfit-integrity.verified` or
  the config. It re-records only `x-okfit-integrity.generated.body`, a derived
  value, so a link repair does not leave the concept looking edited. Editing a
  concept a human had verified makes its verification drift (the content no
  longer matches what was attested); such a concept is listed in `drifts`, for
  the human to re-verify. The server never re-attests.
- Annotations say what it is: not read-only, not destructive (both fixes add
  text and change no meaning under the target, because nothing is written
  through a link, so no link's meaning is changed by a rewrite made elsewhere), idempotent (a second call
  plans no edits) and closed-world.
- Calls run under one semaphore, so two calls never interleave their plans and
  writes. It carries no replay key: a replayed first result would be wrong
  once the bundle changed.

**The residual race.** The engine checks each file just before its atomic
write and refuses one that links out of the bundle, and the write itself is
confined to the bundle root (`AtomicFile.write` with `confineTo`,
spencerbeggs/effected#1452): a link at the file or at a directory below the
root is refused, and the kit checks again before it opens the temp file and
just before the rename. That closes a link present at the check or swapped in
before the last of those checks. It does not close the instant between the last
check and the rename call: core `FileSystem` names files by path with no
directory handle, so a link swapped in then can still redirect the rename. The
tool description and the server instructions say so, and so does this record; the same window
is documented for reads in okfit-dev/okfit#524 (closed on Linux by the open file's true path, `/proc/self/fd`).

**The language server stays write-free.** It computes edits and sends them to
the client as versioned `workspace/applyEdit` requests, so the client applies
them to its own buffers; the server never writes a file.

## Alternatives rejected

One generic write tool would have to be allowed or refused as a whole, and each kind of change added to it later would be allowed by a permission given for another. A `fix: true` argument on `validate_bundle` would turn a read tool into one
that sometimes writes, and a client could no longer allow it unattended. A
general converter would write cases that need a human's judgement. Stamping an uncommitted concept with the current time was rejected: outside a pre-commit hook nothing says that the text will be committed now, so the stamp would be a guess. Leaving
the server read-only would leave an agent with no shell unable to finish a
migration the report starts.

## Consequences

- The server instructions say every tool but the three apply tools is
  read-only, and the interface concept lists every tool.
- The server still has no state to corrupt: every tool reloads the bundle per
  call, and a write tool writes each file atomically.
- Only the `okf-upgrade` skill names a write tool; the `okf-docs` and
  `okf-publisher` agents keep the read tools only.
- A human still re-verifies every concept a tool lists in `drifts`; the
  server never attests anything.
