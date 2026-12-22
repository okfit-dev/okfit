---
"@okfit/cli": minor
---

## Features

* Every command that resolves the bundle set, whether it reads or writes, prints one note on stderr when the project root lies inside a checkout that another config declares: that config's `access` does not apply there. Output on stdout and exit codes are unchanged.

## Bug Fixes

* `okfit mv` makes the destination's directories one at a time, each confined to the bundle.
