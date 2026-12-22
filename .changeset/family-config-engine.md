---
"@okfit/engine": minor
---

## Features

* A severity applies per file: `[overrides.<id>.lint]` changes, raises or turns off a code for the files it selects. A code that is `off` in `[lint]` and set in an override is checked for those files.
* The engine runs core's `override-unmatched` check.
* A check whose severity differs by path is listed with the severity `mixed`.

## Bug Fixes

* A `[lint.<namespace>]` table, or a key in one, that sets nothing is reported as `config-unknown-key`, in `[lint]` and in an override. It was silent. New warnings can appear in a project whose config did not change, and a project with `config_unknown_key = "error"` can start to fail.
* An unknown key in a config that has no bundle of its own is reported as `config-unknown-key`, on the file that holds it. Such a config was never checked.
