---
"@okfit/engine": minor
---

## Features

* `loadEach(set)` loads every present bundle of a set on its own and returns each bundle or its load error, where `loadSet` fails whole

## Bug Fixes

* `runSet` and the engine load the bundles to validate and the ones their declared references point into, not every present bundle, so an unrelated bundle that cannot be read no longer fails the run
* `runSet` reads each bundle once, where it read each one twice
* `runSetGraph` reports a cross-bundle edge once per source, target and kind
* `ConceptQuery.listInSet` accepts a type or tag that any of the bundles declares, also when no single bundle declares every requested name; over several bundles, `valid` on the error lists the names of all of them
