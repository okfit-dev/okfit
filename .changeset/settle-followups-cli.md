---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit bundles settle` prints a `next:` command once per checkout when several outcomes share it, and one `--drop` command for all invalid entries and commits left behind by earlier updates, which settle only lets go together
* The `unresolved-conflict` refusal of `okfit bundles submit` says what to do once
