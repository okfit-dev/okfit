---
"@okfit/engine": minor
---

## Features

* `mergeResolvedConfig` merges a project's config over the config a profile defines and okfit's defaults, as `resolveProjectConfig` does. Use it instead of calling `OkfitConfig.merge` twice, so what your program reports agrees with what `okfit validate` reports.
