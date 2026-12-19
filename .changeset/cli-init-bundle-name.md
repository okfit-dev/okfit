---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit init` names the bundle in its checkout-boundary refusals the way the other commands do: its directory's name without line breaks, control characters, bidi controls or TAG characters. The name it shows is one that `--bundle` reaches.
