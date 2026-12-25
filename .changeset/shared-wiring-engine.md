---
"@okfit/engine": minor
---

## Features

* `projectFolder` builds the `FolderInput` of a directory, with the root, config, local-overlay and order options a front end passes.
* `profileCodeTrust` builds the profile-code gate a front end provides (the process owner, the trusted roots and the user's grants) from the values it read of its process, with the note to show when an entry of the trusted roots is ignored.
* `configServicesLayer` provides every service config resolution needs, named by the type `ConfigServices`, so a library consumer provides one layer. With no gate it holds all profile code.

## Bug Fixes

* A failure in an engine step names the call that asked for the step, and no longer the span the engine was built in.
* Bundles of one set that name the same unknown profile are warned about once in a resolution, not once per bundle.
