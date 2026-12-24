---
"@okfit/cli": minor
---

## Features

* `okfit validate` in a repository that has no bundle and declares none says so and exits `0`, where it failed with exit `3`, so one CI job can run it everywhere. `--format json` prints a report with `bundles: []`. A declared bundle that is missing still fails, and so does a run that names a target, `--bundle`, `--document` or `--fix`.
