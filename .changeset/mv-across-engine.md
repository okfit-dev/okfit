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

* A move no longer crashes on a link that holds an image with the same destination, such as `[![a](x.md)](x.md)`.
* A move edits an image's own destination, also when its description holds the same link beside a bracket in raw HTML, an autolink or a title, or when the destination ends in a quote.
* `runMove` refuses with `changed-during-read`, and writes nothing, when a file changed since it was read. It used to overwrite the change.
* `runMove` looks at the destination again before the first write and just before the rename, and refuses or stops when it finds a file there.
* A write that fails part way through a move fails with `MoveWriteError`, which names the files already written and how to finish.
