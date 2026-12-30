---
"@okfit/engine": minor
---

## Features

* Export the derivation, trust and git history code that `@okfit/profiles` held: `Derivation`, `Trust`, `DriftReason`, `GitHistory`, `Canonical`, `BodyProvenance`, `RepositoryConfigRefusedError` and their types and errors. A program that provides `GitHistory` to the engine must take it from here, because the service's key is now `@okfit/engine/GitHistory`.
