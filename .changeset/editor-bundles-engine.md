---
"@okfit/engine": minor
---

## Features

* `bundleRows(set)` answers one row per declared bundle, present or not: the fields of `describeBundle`, whether it is the project's own, its purpose, its description and its concept count, which is `null` for a bundle that is absent or cannot be loaded. A caller that already holds loaded bundles passes them through `load`
* `FolderInput` takes an optional `order`, the folder's place among the workspace folders. A bundle root that several folders hold is validated with the entry of the first folder whose own bundle it is, else of the first that holds it present
