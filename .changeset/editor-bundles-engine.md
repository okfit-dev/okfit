---
"@okfit/engine": minor
---

## Features

* `bundleRows(set)` answers one row per declared bundle, present or not: the fields of `describeBundle`, whether it is the project's own, its purpose, its description and its concept count, which is `null` for a bundle that is absent or cannot be loaded. A caller that already holds loaded bundles passes them through `load`
