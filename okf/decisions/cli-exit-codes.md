---
type: Decision
title: Exit codes are a fixed six-value total order
description: okfit's exit codes form one fixed, non-configurable total order from 0 to 130, where warnings and info never change the result.
tags:
  - architecture
generated:
  by: human:spencer
  at: 2026-12-23T23:51:30Z
status: stable
verified:
  - by: human:spencer
    at: 2026-09-07T20:49:06Z
  - by: human:spencer
    at: 2026-10-11T14:21:44Z
  - by: human:spencer
    at: 2026-11-30T20:00:57Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
x-okfit-integrity:
  generated:
    body: 97024d99a2948004
  verified:
    by: human:spencer
    at: 2026-12-24T02:21:58Z
    content: e3cc491158c64688
---

# Exit codes are a fixed six-value total order

## Context

`okfit validate`/`init`/`context` all need one exit-code contract simple
enough for a shell script — this repo's CI step, the plugin's `PostToolUse`
hook — to branch on without parsing the JSON envelope.

## Decision

The total order is: `130` interrupt, `64` usage error, `3` infrastructure
failure, `2` one or more conformance diagnostics of severity error, `1` one
or more lint or profile diagnostics of severity error, `0` otherwise; higher
wins when several tiers apply; warnings and info never change the exit code;
profile diagnostics fold into tier 1
(ruling K-7).

A request okfit refuses because of what the caller asked is `64`, not `3`: an
unknown `--bundle` name, a write that names a read-only bundle, and a config
that describes a bundle set that cannot exist (two bundles with one name or one
real directory) each carry exit `64` on their own error. The same holds for every write okfit declines: a link
`init`, `new`, `mv`, `verify`, `verify --revoke` or `sync --publication` will not write through, a file `init` or `new` would
overwrite, and every refusal of `verify`, whatever its reason. `3` is left for a file, a config or a git that could not be
read or written, so a caller can tell a refused request from a broken disk; a write of `mv` that fails part way is `3`. One stop part way is still `64`: a link found at a file `mv` is about to write is
`write-refused`, even after other files were written. A link found at the destination directory after the writes is `3`. `okfit trust` and `okfit untrust` run no lint or conformance tier either: a refusal about what was asked (the project does not allow profile code, no terminal to ask in and no `--yes`, an agent audience, two other owners, a bound of the grants file) is `64`, a grants file that cannot be trusted is `3` and is never rewritten, a lock another run holds or a failed write is `1`, and declining the question is `130`. An unreadable local
config file and a file that is not valid UTF-8 where a command must read it as
text are infrastructure failures, `3`. A bundle that is not mounted never moves
the code. `okfit bundles`, `bundles mount` and `bundles update` run no lint or conformance tier: they use `1` for a git failure
on one checkout, and `0` for a skipped or `unavailable` one. A `mount` or `update` that meets an invalid checkout in scope (a path that can never be mounted as declared), or a list that names one, processes every other checkout, prints every row and exits `64`, which wins over a `1`; an unnamed list reports the row and exits `0`. A set that cannot be resolved after a write is `64` and the write's rows still print; `bundles add` uses `1` for a project config lock another process holds or a config that cannot be written, and `3` for a config that cannot be read.

## Alternatives rejected

A bitmask or a distinct code per diagnostic category would let a caller
distinguish "one lint error" from "one profile error", but every real
consumer of this exit code — a plain CI `run:` step, the plugin's hook —
only ever needs "did this pass, and if not, how badly", which a total order
already answers.

## Consequences

Task V2's CI step can rely on a plain non-zero exit failing the job with no
wrapper or `echo $?`; Task V3's verification gate additionally distinguishes
the ten `require-verified-unmet` lint warnings from a lint error precisely
because warnings are defined to never move the exit code off `0`. Over several
bundles the code is the worst across them ([the CLI's bundle
sets](../interfaces/cli-commands.md)).
