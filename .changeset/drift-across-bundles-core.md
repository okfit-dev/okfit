---
"@okfit/core": minor
---

## Features

* `Facts.ReferencedConcepts` holds each `name:path` reference of a bundle that is a concept of a loaded bundle, as `{ bundle, id, body }`, where `body` is the digest of the concept's body. `ReferencedConcept` and `ReferencedConcepts` are its types.
* A profile's code module can read it as `api.Facts.ReferencedConcepts`. The contract stays at version 1.
