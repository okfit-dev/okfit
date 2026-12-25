---
"@okfit/mcp": minor
---

## Features

* `apply_lint_fixes` writes the safe fixes `okfit lint --fix` makes, in one bundle or, with `outside: true`, in the files `[markdown] files` names. `dry_run: true` answers the plan. It refuses a read-only bundle as data, never writes `verified` or the config, and names the verified concepts it changed.
