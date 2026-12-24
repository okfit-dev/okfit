---
"@okfit/cli": minor
---

## Features

* `sync`, `verify`, `verify --revoke`, `validate --fix`, `lint --fix`, `mv`, `new` and `init` refuse a mounted bundle whose own `okfit.toml` says `[bundle] access = "read"`, though the project mounts it read-write. `bundles submit` does not carry changes to it. The repository that holds the bundle is not stopped.
* A project cannot get round that by declaring a directory inside the bundle, or by a link or another letter case. From a bundle it declares around a read-only one, a command that would write a file of the inner bundle is refused and `bundles submit` leaves the change in place.
* The refusal and the `skipped bundle` note name the bundle's own `okfit.toml` when it made the bundle read-only, beside the checkout when both did.
* `okfit context` says what made each listed bundle read-only: `read_only_by` in JSON and a `read-only by:` line in text.

## Bug Fixes

* A bundle that is `invalid` because its own config cannot be read is listed as `read`, since that file may make it read-only.
* A `[bundles.<name>]` table whose bundle has an `okfit.toml` that cannot be read, or that is a directory or a FIFO, makes that bundle `invalid`. It no longer fails the whole set.
