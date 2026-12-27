---
"@okfit/engine": patch
---

## Bug Fixes

* A mounted bundle's config that does not load is reported at the severity your `[lint] bundle_config_invalid` sets, not always as an error. When several folders of a workspace hold the file, the most severe of their settings counts.
* The `branch-exists` refusal of a submit names the branch and the git commands to look at it, keep it and delete it.
