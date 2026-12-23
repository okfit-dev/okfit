---
"@okfit/cli": minor
---

## Features

* `okfit lint --fix` applies the safe fixes of what it finds and reports what remains, with the exit code of what remains. `--dry-run` prints the plan and writes nothing. `--code` keeps to one code or to a namespace such as `markdown`.
* Over several bundles it fixes every writable one and says which it skipped. A verified concept that a fix changes is named, since a person has to verify it again.
