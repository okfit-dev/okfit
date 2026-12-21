---
"@okfit/profiles": minor
---

## Features

### `Trust` exposes the pieces of a concept's signal

A concept's trust signal splits into the part that needs the clock and the part that does not, so a caller can keep the second and recompute only the first.

* `Trust.inputWith(concept, humans)` builds the integrity input from an `[actors].humans` allow-list
* `Trust.contentDigest(concept)` is the one effectful step: the digest a bound verification is checked against, or why it cannot be had (`ContentDigest`)
* `Trust.parts(concept, humans, content)` returns the signal's tier and integrity decision (`SignalParts`) without a clock
* `Trust.withClock(concept, parts, now)` adds the staleness at `now` and returns the `ConceptSignal`

`ContentDigest` and `SignalParts` are exported as types. Nothing was removed or renamed.

## Performance

* `software-project/publication-drift` hashes no source while that code is `off`.
* `Trust.signals` no longer opens a `Trust.signal` span for each concept. A call to `Trust.signal` alone still opens it. A trace of an edit on a large bundle is much smaller; a dashboard that counted `Trust.signal` spans under `Validate.run` will see none there.
