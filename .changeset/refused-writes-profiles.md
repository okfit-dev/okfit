---
"@okfit/profiles": minor
---

## Breaking Changes

* `HumanActorNotAllowedError` carries the exit code `64`, a refused request. It carried none, so the CLI exited `3`.
