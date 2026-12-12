---
"@okfit/cli": minor
---

## Features

* `okfit context --format json` returns `checks`, the checks the bundle's profile runs, each with its `id`, `source`, `scope`, `codes`, `kind`, `severity`, `status` (`implemented`, `planned`, `unavailable` or `disabled-by-config`) and `requires`, and `config_states`, each config file the command read as `committed` or `rejected`. A set with no bundle of its own, or an invalid bundle, returns `checks: []`.
* The human output of `okfit context` prints one `check <id>: <status>` line for each check that is not implemented, one `config rejected` line for each rejected config file, and `checks: <n> implemented`.
