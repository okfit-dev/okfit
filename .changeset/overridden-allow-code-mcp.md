---
"@okfit/mcp": minor
---

## Features

* `validate_bundle` reports `config-misplaced-key` for a `[profiles] allow_code = true` in a user-level or system config that a project config overrides, where it said nothing. The setting still grants nothing there: put it in the project's `okfit.toml` or `okfit.local.toml`.
