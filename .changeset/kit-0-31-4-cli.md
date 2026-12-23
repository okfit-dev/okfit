---
"@okfit/cli": patch
---

## Bug Fixes

* `--format json` output writes bidi, zero-width and other invisible characters as `\uXXXX` escapes in every command. Only `okfit trust` and `okfit untrust` did before. The parsed value is the same
