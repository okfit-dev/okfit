---
"@okfit/engine": minor
---

## Breaking Changes

* `planMove` and `runMove` require `set`, the bundle set the moved concept's bundle belongs to.

## Features

* `runMove` rewrites the named references and relative links to the moved concept that other present, writable bundles hold. `MovePlan` gains `others`, `left` and `notMounted`.
* Each entry of `MovePlan.edits` carries `before`, the text it was computed from.
* `MoveEnvelope` gains the optional keys `rewritten` and `left`.

## Bug Fixes

* `runMove` refuses with `changed-during-read`, and writes nothing, when a file changed since it was read. It used to overwrite the change.
* `runMove` no longer replaces a file that appeared at the destination after the plan.
* A write that fails part way through a move fails with `MoveWriteError`, which names the files already written and how to finish.
