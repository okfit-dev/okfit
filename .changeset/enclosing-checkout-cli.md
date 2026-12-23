---
"@okfit/cli": minor
---

## Features

* `okfit context` says when the project lies inside a checkout that another project declares: the `enclosing_checkout` key in JSON and an `inside checkout:` line in text, with the checkout's name, its access and the config that declares it. The JSON also lists every checkout that project mounts read-only.
* `okfit init` refuses (exit 64) inside a checkout that another project mounts read-only and that has no config yet. Pass `--root <dir>` to initialise it anyway.
