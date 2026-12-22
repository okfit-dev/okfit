---
"@okfit/cli": minor
---

## Features

* `validate`, `lint`, `context`, `graph`, `query`, `stale` and `bundles`, run with the project root inside a checkout that another config declares, say so in one note on stderr. Output on stdout and exit codes are unchanged.

## Bug Fixes

* `okfit mv` makes the destination's directories one at a time, each confined to the bundle.
