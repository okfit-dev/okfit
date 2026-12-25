---
"@okfit/engine": minor
---

## Features

* `projectFolder` builds the `FolderInput` of a directory, with the root, config, local-overlay and order options a front end passes.

## Bug Fixes

* A failure in an engine step names the call that asked for the step, and no longer the span the engine was built in.
* Bundles of one set that name the same unknown profile are warned about once in a resolution, not once per bundle.
