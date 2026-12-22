---
"@okfit/engine": minor
---

## Breaking Changes

* `source` in `JsonDiagnostic`, `CheckStatusEntry` and `ContextCode` is an open string, where it was a closed list, so its decoded type widens to `string`. A consumer must accept a value it does not know. `KNOWN_SOURCES` lists the values okfit writes today and what each one holds.
* `DiagnosticSource` has a new member, `markdown`, so an exhaustive match over it needs a case. No check reports it yet.

## Features

* `CheckStatusEntry` has an optional `reason`: one plain line that says why a check is `unavailable`. It is present for that status and for no other.
* `CheckStatusName` is the schema of the statuses a check can be listed with.
* `ReportSource` is the schema of the open `source` string.
* An error from a code family core owns counts in `lint_errors` and sets exit code `1`, as an error from core's own lint does.
