---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The `okf-finalize` skill says where to find the `next:` command of `okfit bundles settle` when several outcomes share one
* The session-start hook and the settle monitor no longer name a `--drop` command for one entry while the checkout holds several to drop: they point to `okfit bundles settle`, which prints the commands in the order to run them
