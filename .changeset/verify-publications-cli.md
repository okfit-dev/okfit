---
"@okfit/cli": minor
---

## Features

* `okfit sync --publication` restamps a render source written `name:path` in another mounted bundle. A source that is not mounted keeps its digest and gets a note on stderr. An undeclared, missing or non-concept source is exit `64`.

## Bug Fixes

* The `verify` and `stale --verify` pickers skip a concept that changed or was removed since they showed it, verify the others and exit `0`.
* `okfit verify <id>` refuses, with exit `3`, a concept that changed while its prompt was on screen.
* `verify --all` and `--type` skip a concept that is edited while they run instead of overwriting the edit.
* `okfit validate` no longer reports a Publication's `name:path` render source as a `publication-orphan` error. The reference lints report it, as a warning by default, so `validate` can exit `0` where it failed before. In a bundle that declares no references, `reference_undeclared` in `[lint]` sets the severity.
