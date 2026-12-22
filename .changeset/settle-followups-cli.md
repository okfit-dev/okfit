---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit bundles settle` prints a `next:` command once per checkout when several outcomes share it, and one `--drop` command, before the others, for all invalid or untrusted entries and commits left behind by earlier updates, which settle only lets go together. The `next:` command of an update okfit could not finish names them too, since its entry cannot be dropped while one of them stays
* The `unresolved-conflict` and `unsettled` refusals of `okfit bundles submit` say what to do once
