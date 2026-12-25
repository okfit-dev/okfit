---
"@okfit/mcp": minor
---

## Features

* `list_bundles` and `okf://bundles` say why a bundle failed to load, in `error` on its row

## Performance

* `validate_bundle` with a `bundle` named no longer asks git about the whole project. Its findings are unchanged
* `concept_neighbors` reads the references of the concept it was asked about only, not of the whole bundle
