---
"@okfit/cli": minor
---

## Features

* A `[profiles] allow_code = true` in a user-level or system config is reported as `config-misplaced-key` on that file when a project config overrides it. Until now `okfit validate` said nothing. The setting still grants nothing there: put it in the project's `okfit.toml` or `okfit.local.toml`. This holds with `--config` too.
