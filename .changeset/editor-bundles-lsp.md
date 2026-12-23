---
"@okfit/lsp": minor
---

## Features

* Each bundle in an `okfit/concepts` answer carries its `name`, whether it is the project's `own`, and its `access` (`read` or `read-write`)
* A new `okfit/bundles` request answers every declared bundle, present or not, with its state, purpose, description, concept count, why it is read-only and the checkout to mount when it is missing. It is advertised as `experimental.okfitBundles`
