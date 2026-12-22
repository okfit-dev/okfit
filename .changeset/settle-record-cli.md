---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit bundles settle --drop` also takes the topic of a commit left behind by an earlier update, and says when a dropped change could not be saved (`unsaved` in JSON) or was read from a commit okfit did not make (`from`)
* `okfit bundles settle` says that a backup left behind may hold edits that are not in the checkout, also when nothing is in flight
* A settle that refuses to move a checkout names, on stderr, the commits it would lose and how to go on
* `okfit bundles submit` names a conflict path it stopped waiting for because it leads out of the checkout (`settled.outside` in JSON)
