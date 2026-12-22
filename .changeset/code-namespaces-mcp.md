---
"@okfit/mcp": minor
---

## Features

* The output schemas of `validate_bundle` and `describe_vocabulary` give `source` as a string, not an enum. Its description names the known values, and a client must accept one it does not know.
* An entry of `checks` in `describe_vocabulary` can carry `reason`, which says why the check is `unavailable`.
