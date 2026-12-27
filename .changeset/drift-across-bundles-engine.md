---
"@okfit/engine": minor
---

## Features

* The engine supplies `Facts.ReferencedConcepts` to checks, from the bundles of the set that are loaded. It resolves and hashes nothing when no check that runs reads the fact. An edit in the other bundle that changes no referenced body reruns no check that reads it.
