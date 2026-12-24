---
"@okfit/engine": minor
---

## Breaking Changes

* `access` of a mounted bundle whose own `okfit.toml` cannot be read or decoded (state `invalid`) is `read`, where it was what the project declared: the file may say so.
* `read_only_by` in `bundleRows` also names what is not a checkout: `[bundles.<name>]` when that table made the bundle read-only, and `okfit.toml` for the bundle's own config. A read-only bundle always has it.

## Features

* A bundle whose own `okfit.toml` says `[bundle] access = "read"` is read-only wherever another project mounts it, and no `access` of that project raises it. The repository that holds the bundle is not held. The narrowest of the checkouts, the `[bundles.<name>]` table and the bundle's own config wins.
* `BundleEntry` has `ceiling` (`declared` or `unread`) and `readOnlyTable`, `BundleReadOnlyError` has `ceiling` and `table` and says so in its message, and `readOnlyNames` gives the `read_only_by` of an entry.
* `ceilingOver` says whether a directory about to be written lies in a mounted bundle its own config makes read-only, and which directory holds that config.
* `assertFilesWritable` refuses files that lie in such a bundle inside the one being written. Every writer runs it just before it writes, on the configs as they are then. `BundleEntry` and `BundleReadOnlyError` have `ceilingRoot` when the config is not at the bundle's own root.
* The context envelope's `bundles` carry `read_only_by`.
* `[bundle] access` in a file where it does nothing (a user-level config, the local file, a config whose bundle is at another path) is reported as `config-misplaced-key`.

## Bug Fixes

* An `okfit.toml` that cannot be read at the root of a `[bundles.<name>]` table's bundle makes that bundle `invalid` and no longer fails `resolveBundleSet`.
* Two spellings of one directory on a case-insensitive disk are one bundle root.
