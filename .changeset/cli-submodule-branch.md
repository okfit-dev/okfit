---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit bundles add` and `okfit bundles mount` work for a new submodule whose `branch` is not the repository's default branch. The add failed with `is not a commit and a branch … cannot be created from it`.
