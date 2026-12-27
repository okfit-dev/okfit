---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The plugin asks for `@okfit/cli` 0.26.0 or newer. The `okf-finalize` skill runs `okfit lint --fix`, which 0.25.0 does not have, and a session on 0.25.0 was not told to update
