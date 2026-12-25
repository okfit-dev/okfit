---
"@okfit/engine": minor
---

## Features

* `machineConfigPaths()` names the user and system config files okfit reads below a project's config, whether they exist or not
* Each profile in the `TrustEnvelope` has `pinned`: `false` for a profile outside the repository, whose digest no grant records
* `referenceValues` takes the concepts to read as an optional third argument. Without it, it reads the whole bundle as before
* A `BundleRow` of a present bundle that could not be loaded has `error`, the reason

## Bug Fixes

* `planNew` finds a name that differs only in a final sigma, or in a sharp s written as `ss`. macOS takes each pair for one file
