---
"@okfit/engine": minor
---

## Features

* `applyFixes` applies the safe fixes of a bundle's findings, or plans them with `dryRun`, and `planFixes` is the planner under it. A write that fails is a `FixWriteError`.
* `Engine.fixes` answers the findings of the last validation that carry a fix, and `Engine.fixesIn` those of a text you hold.
* A fix from a profile's check is cleaned as its message is, and dropped when it is ill formed.
* The JSON report has an optional `lint_fixes` key.
