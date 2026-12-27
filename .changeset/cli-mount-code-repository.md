---
"@okfit/cli": minor
---

## Features

* A project can mount another code repository and read the bundle it has at home, without adding a config to that bundle. It is validated by that repository's own config and is always read-only.
* `okfit validate` and `okfit lint` print a mounted code repository's bundle as one line with its counts, and its findings no longer decide the exit code. `--bundle <name>` lists them. One that cannot be read stops no command, and an id it shares with the project means the project's.
* A bundle that is not mounted says why, and `okfit bundles`, `okfit bundles add` and `okfit context` say why a checkout gives no bundle.
