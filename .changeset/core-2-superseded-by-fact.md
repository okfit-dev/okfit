---
"@okfit/core": minor
---

## Breaking Changes

* `CoreChecks.supersededByUnresolved.reads` is now `{ resolved: Facts.SupersededByTarget }`, where it was `{ targets: Facts.LinkTargets }`. A runner of your own that resolves the check's reads must resolve the new key `resolved` (and no longer `targets` for this check), or registry validation refuses the check. Migrate by resolving `Facts.SupersededByTarget` for the document and passing it as `resolved`.

## Features

* `Graph.supersededBy(concept, targets)` resolves a deprecated concept's `superseded_by` the way the check judges it: `undefined` for a concept that is not deprecated or sets none. `targets` is a thunk, asked only when there is a value to resolve.
* `Facts.SupersededByTarget` is the document-scope fact that holds that resolution. `CoreChecks.supersededByUnresolved` reads it, so the check reruns when its own document's resolution moves and not for a heading or a file it does not name.
* A memoized check may now require `Path.Path` beside `Digest`, so a check joins paths with the `Path` service instead of importing `node:path`. `EngineFactServices` includes it. `Path` is pure and fixed for the life of the engine, so a result kept until a fact moves cannot go stale on it. `FileSystem` and an undeclared `GitFacts` or `DiskFacts` are still refused.
* `MemoizedInput` gains an optional `off`: the codes of the check that are configured `off` for the root, so a check that weighs a code at a cost can skip it. The runner reruns the check when a code's severity changes.
