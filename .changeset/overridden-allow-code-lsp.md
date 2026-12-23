---
"@okfit/lsp": minor
---

## Features

* The editor shows `config-misplaced-key` for a `[profiles] allow_code = true` in a user-level or system config that a project config overrides, where it showed nothing. It is placed on the project's config and names the file. The setting still grants nothing there: put it in the project's `okfit.toml` or `okfit.local.toml`.
