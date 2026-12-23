---
type: Decision
title: okfit sync's log mode appends into the newest logged day and dedupes on its own spellings
description: Log mode adds items for every committed concept dated on or after the newest logged date, appending into that day's existing group when no mechanical item already names the concept; --since widens the floor on request.
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-19T23:42:36Z
status: stable
verified:
  - by: human:spencer
    at: 2026-09-24T00:20:55.156Z
  - by: human:spencer
    at: 2026-10-11T14:21:44Z
  - by: human:spencer
    at: 2026-10-11T15:55:11Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
x-okfit-integrity:
  generated:
    body: 745ab85882be0684
  verified:
    by: human:spencer
    at: 2026-12-22T19:28:53Z
    content: 921da96dcd2a38e0
---

# okfit sync's log mode appends into the newest logged day and dedupes on its own spellings

## Context

An earlier rule only added items for dates strictly after the newest
`## YYYY-MM-DD` group, so a concept committed on a day that already had a
group -- the common case, since `okfit init` writes the day's group and the
first concepts land the same day -- was never logged at all (issue #18).
That rule existed because `log.md` is reserved and derived yet also
curated, hand-editable history, so regenerating it wholesale from git
history would discard hand-written refinements. The protection was
stronger than that guarantee needed: `mergeLog` already appends new
items after an existing group's verbatim text without touching a byte of
it, so the protection was stronger than the guarantee needed.

## Decision

Log mode's window is inclusive of the newest logged date. For each
committed concept dated on or after that floor, the item is added unless
the group for that date already holds an item whose text is exactly
`Added <title>` or `Updated <title>` -- the two spellings `sync` itself
writes. Hand-written prose is never parsed or compared. `okfit sync
--since <YYYY-MM-DD>` replaces the default floor with an explicit one, for
back-filling an older range on purpose. Existing groups keep every byte
they had, and so does everything before the first group (the title and any prose an author wrote under it, #523); new items are appended after the last existing item. A `##` section whose heading is not a date is an author's text too: it is kept verbatim, in the position it had, which is right after the dated group above it (before the first group it is part of the text under the title), so adding or sorting dated groups never drops, moves or rewrites it. A new date between two groups goes after the sections of the group above it.

## Alternatives rejected

Keeping the strictly-after rule and asking the finalize skill to
hand-write the missing line was rejected because it made the most common
migration shape (init and first concepts on one day) silently unlogged.
Deduplicating against prose by fuzzy match was rejected because it
would require log mode to parse prose it did not write, a comparison
with no reliable answer.

## Consequences

A same-day concept now gets its `Added` line on the next `sync`. A human
who wrote "Added Foo" by hand in the mechanical spelling suppresses the
mechanical line; one who described it in other words gets both, which is
the documented price of never reading prose. `--since` is the only way to
reach back past the newest logged date.
