---
"@okfit/lsp": patch
---

## Performance

* A project with several mounted bundles is resolved once when a file in it changes or is saved, not once more for each bundle that is checked again. In a project with 11 bundles the diagnostics arrive in less than half the time
