---
"@okfit/mcp": minor
---

## Features

* okfit reads git in a checkout of `kind = "path"` (the default) the way it reads it in the project's own repository. A working clone with ordinary settings, such as `commit.template` or `core.fsmonitor`, is now checked instead of refused, and no program its git config names is run. `validate_bundle` and `stale_report` then answer for its bundle.
