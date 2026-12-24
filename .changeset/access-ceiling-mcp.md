---
"@okfit/mcp": minor
---

## Features

* `apply_migration_fixes` refuses a mounted bundle whose own `okfit.toml` says `[bundle] access = "read"`, and its hint says that the fixes belong in the repository that holds it. When that file cannot be read, the hint says to have it repaired.
* `read_only_by` in `list_bundles` and `okf://bundles` also names the project's `[bundles.<name>]` table and, as `okfit.toml`, the bundle's own config.
