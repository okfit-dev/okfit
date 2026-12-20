---
type: Limitation
title: A confined read can still be redirected on macOS and Windows
description: "On macOS and Windows a read confined to the bundle root can be redirected outside it by swapping a directory above the file for a link between the check and the open, because the open file's true path is only compared with the root on Linux; verify's read-then-write adds a second race that can splice outside text into a bundle file."
x-okfit-bounds: ../interfaces/cli-commands.md
tags:
  - security
sources:
  - resource: ../../packages/core/src/ConfinedRead.ts
    title: readConfinedBytes compares the open file's true path with the root only where the platform names it.
  - resource: ../../packages/engine/src/sync/write.ts
    title: readConfined and writeConfined are the kit's AtomicFile read and write confined to the bundle root.
  - resource: ../../packages/engine/src/verify/run.ts
    title: verify reads a file, splices its text and writes it back.
generated:
  by: okfit/claude-code
  at: 2026-12-19T23:02:22Z
status: draft
x-okfit-integrity:
  generated:
    body: b27cd3e6dd5a476c
---

# A confined read can still be redirected on macOS and Windows

## Condition

A process that can change the bundle's directories swaps a directory above a concept
file for a link that leaves the bundle (or leads to another file inside it) after
okfit's check of the path and before its `open`, and swaps it back before the read's
last by-path check. Every read okfit makes of a bundle file is confined this way:
core's `readConfinedBytes` and `readConfinedPrefix` (the loader, the MCP resources,
`okfit context --index-text`) and the kit's `AtomicFile.readText` with `confineTo`
(`readConfined`, which sync, verify and `mv` use before they edit a file).

## Symptom

On Linux nothing happens: after the open, the file is asked where it really is
(`/proc/self/fd/<fd>`, through the kit's `OpenFile.truePath`), and a file outside the
root's real path is refused as `outside`. On macOS and Windows, in a Linux container
without `/proc`, and on a file system whose files carry no descriptor, that answer does
not exist, so the checks that remain (by path before and after the open, and the
`dev`/`ino` comparison of the open file with the path) can all pass while the bytes
come from the file the link led to. The text of a file outside the bundle can then be
returned by `get_concept`, an MCP resource or `context --index-text`.

`verify` makes it worse by writing what it read. A swap during its confined read, and a
swap back before its write, lets it splice a verification into text taken from the
outside file and write that text into the bundle file: the write itself is confined
and lands inside the bundle, so nothing outside is changed, but the bundle file now
holds outside content. `sync`'s stale check at `applySyncPlan` passes once the link is
swapped back, for the same reason. Both are reasoned from the code and are not
reproduced; a swap and a swap back must each land inside a window of a few system
calls.

## Why it is acceptable, and what would fix it

A committed link is refused at plan time on every platform, so a mounted bundle's own
files cannot do this: it needs a second process with write access to the bundle's
directories, running at the same moment, and winning a race measured in microseconds.
That process could write the concept files directly. Core's `FileSystem` has no
`openat`, so a read cannot be made relative to a directory it already holds, and
okfit retries nothing, because a retry only widens the window. Linux, where most
servers and CI runners are, closes it.

A fix needs the open file's real path on the other platforms (`F_GETPATH` on macOS,
`GetFinalPathNameByHandle` on Windows) in the kit's `OpenFile.truePath`, or an
fd-relative open in core's `FileSystem`. Either would close the read and the verify
case at once. See [Command-line interface contract](../interfaces/cli-commands.md).
