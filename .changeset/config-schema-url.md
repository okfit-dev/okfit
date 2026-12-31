---
"@okfit/core": patch
"@okfit/cli": patch
---

## Bug Fixes

* The JSON Schema document of the config file names its address in `okfit-dev/okfit`, where the repository is now, and `okfit init` writes that address in the `#:schema` line of a new config. To move a config you already have, change `spencerbeggs/okfit` to `okfit-dev/okfit` in that line.
