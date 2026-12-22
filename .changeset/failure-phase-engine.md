---
"@okfit/engine": minor
---

## Breaking Changes

* `site` on a `Failed` `FolderState` is a `FailureSite`, no longer an `Option` of one, and its `path` is an `Option<string>`. Every failed folder now has a site.

  **Migration:** read `state.site.path` and `state.site.range` where you read `Option.map(state.site, ...)`. Drop any code that looks for a `path` on `state.error`: `site.path` holds it for every error that names one.

## Features

* `FailureSite.phase` (`FailurePhase`) says which step of resolving the folder failed: `project-config`, `local-config` or `bundle-set`
* `site.path` is set for a file that could not be read and for a platform error, not only for a config that is missing or malformed
* `site.projectConfig` is the config file the folder had found when it failed, if any: the file to show a `bundle-set` failure on
* `describeFolderError(error, phase)` gives a folder's error as text, and leads a failed read with its phase
