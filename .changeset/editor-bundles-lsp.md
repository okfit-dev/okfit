---
"@okfit/lsp": minor
---

## Features

* Each bundle in an `okfit/concepts` answer carries its `name`, whether it is the project's `own`, and its `access` (`read` or `read-write`)
* A new `okfit/bundles` request answers every declared bundle, present or not, with its state, purpose, description, concept count, why it is read-only and the checkout to mount when it is missing. It is advertised as `experimental.okfitBundles`
* `okfit/bundleChanged` has a third reason, `set`, sent once when a workspace folder's set gains or loses a bundle or a mounted bundle appears or goes. The server asks the editor to watch each declared checkout and mounted bundle directory and those above them (at most 256, a project's own declarations first), so mounting a checkout is noticed without a restart

## Bug Fixes

* A window that holds a project and, as a folder of its own, a checkout the project mounts no longer revalidates the shared bundle on every request, which made an editor refresh without end. The bundle counts as the project's own only when it is for every folder that serves it
* A bundle that several workspace folders serve takes its name, config and profile from one of them by a fixed rule: the first in workspace order that holds the code of its profile, else the first whose own bundle it is, else the first. A project that refuses the profile code of a bundle it mounts is not overruled by the checkout being open as a folder that allows it. Closing that folder, or editing its config, moves the bundle to the next one without a restart
