---
"@okfit/cli": minor
---

## Features

* `okfit mv` rewrites references to the moved concept in the project's other writable bundles, and lists each one it left with the reason. Bundles that are not mounted get one note on stderr. Output for a project with one bundle is unchanged.

## Bug Fixes

* `okfit mv` refuses to run over an edit made since it read the file, and never replaces a file that appeared at the destination.
* When a write fails part way, `okfit mv` names the files already written.
