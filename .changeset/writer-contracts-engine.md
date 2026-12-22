---
"@okfit/engine": minor
---

## Breaking Changes

* `entry`, the bundle a writer writes into, is required on `runSync`, `planSync`, `stampPublication`, `runVerify`, `runVerifyBatch`, `runVerifyIds`, `runRevoke`, `runRevokeIds`, `runMove` and `runNew`. Without it a writer used to skip the access check.
* `applyMigrationFixes` takes `ApplyMigrationFixesOptions`, which carries `entry`. `MigrationFixOptions` no longer does.

## Features

* `enclosingCheckout` finds the declared checkout that a project root lies inside.

## Bug Fixes

* `runMove` makes the destination's directories one at a time, each confined to the bundle, so a link swapped in while it runs gets at most one empty directory made through it.
