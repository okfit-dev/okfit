---
"@okfit/lsp": minor
---

## Breaking Changes

* The package exports what an embedder or a client needs and nothing else: `serve`, `LspTransport`, `makeReferenceTransport`, `LspError`, `LSP_VERSION`, their types, and the names and shapes of okfit's own requests, notifications and commands (`OKFIT_COMMANDS`, `OKFIT_CODE_ACTION_KINDS`, `CONCEPTS_REQUEST`, `BUNDLES_REQUEST`, `BUNDLE_CHANGED_NOTIFICATION` and their results). The `register*` features, the session registry, the scheduler, the diagnostics publishers, the edit and convert helpers and the re-exported protocol types are internal.
