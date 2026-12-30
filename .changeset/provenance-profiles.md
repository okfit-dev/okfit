---
"@okfit/profiles": minor
---

## Breaking Changes

* The package no longer exports the derivation, provenance, trust and git code. Import `Derivation`, `Trust`, `GitHistory`, `Canonical`, `BodyProvenance`, `RepositoryConfigRefusedError` and their types and errors from `@okfit/engine`.
* `Provenance`, `RepositoryTrust`, `asConsumerRepository`, `asDeclaredCheckout`, `inBundleRepository` and `refusedRepositoryKeys` are internal to the engine and are exported nowhere.
* `@effected/git`, `@effected/glob`, `@effected/jsonc`, `@effected/source` and `@effected/walker` are no longer peer dependencies.

## Features

* `Publications.bodyOf` and `Publications.bodyDigest` give the text and the digest that a Publication's stamp records of a source.
