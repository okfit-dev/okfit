---
"@okfit/core": minor
---

## Features

* `[types.<Name>.shape]` declares the sections a concept of the type holds, their order and what each must contain; `shape = false` turns it off at that layer
* Six lint codes report a body that departs from its shape: `shape-section-missing`, `shape-section-order`, `shape-section-content`, `shape-section-unexpected`, `shape-section-duplicate` and `shape-lead-missing`. `shape-section-words` is declared and planned: nothing raises it yet
* `Shape` exports the schema and the pure `resolve`, `compare`, `message`, `insertion` and `fix`
* A misspelt key of a shape table is reported as `config-unknown-key`

## Other

* A profile's code module receives `ProfileFacts`, a frozen object of the facts it had before and `ReferencedConcepts`. Facts added for core's own checks are not part of the profile contract
