---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit bundles settle` and `okfit bundles submit` no longer save another copy of a withdrawn or dropped change each time the move is refused. A run finds the patch that is already there by its content, so 99 refusals no longer block it for good
