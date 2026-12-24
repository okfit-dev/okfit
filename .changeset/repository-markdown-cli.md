---
"@okfit/cli": minor
---

## Features

* `okfit lint` also judges the Markdown files outside every bundle that `[markdown] files` in the project's config names, by the `markdown/*` rules. `--fix` fixes them, confined to the project root. A path or a glob of such files works as a target. Without the key every report is unchanged.
* `--require-secrets` with only such files in the run is a usage error, since they are not checked for secrets.
