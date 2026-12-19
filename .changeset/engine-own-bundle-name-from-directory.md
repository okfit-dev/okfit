---
"@okfit/engine": minor
---

## Features

* `ownNameFromDirectory(bundleRoot, path)` is exported. It returns the name the project's own bundle takes from its directory when `[bundle] name` is not set, so a front end can name that bundle the way the engine does.

## Bug Fixes

* The project's own bundle, when `[bundle] name` is not set, takes its directory's name without line breaks, control characters, bidi controls or TAG characters, and `okf` when nothing is left.
* A cleaned name equal to another bundle's fails as a duplicate. The error names the own bundle as taken from its directory and says to set `[bundle] name` to choose another.
