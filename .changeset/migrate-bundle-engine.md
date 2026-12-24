---
"@okfit/engine": minor
---

## Breaking Changes

* Each entry of `MigrationFixPlan.refused` is a `MigrationRefusal`, which has a required `cause`.

## Features

* `MigrationRefusalCause` says as data why a migration fix was refused, such as `ReferencesRemain` with how many, or `FilesLinkOut` with which. `migrationRefusalText` words a refusal without the flags of the command line. `reason` is unchanged.
