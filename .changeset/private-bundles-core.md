---
"@okfit/core": minor
---

## Features

* `[bundles.<name>]` and `[checkouts.<name>]` take `private = true`, which says that a public file of the project must not name the concepts of that bundle, or of any bundle in that checkout. `private-concept-named` is a new lint code, `warn` by default, set in `[lint]` as `private_concept_named`.
