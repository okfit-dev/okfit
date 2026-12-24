---
"@okfit/engine": minor
---

## Features

* `unknownFixCodes` says which of a list of codes and namespaces name no lint code.
* `importMarkdownlint` and `markdownlintToToml` turn a markdownlint or `markdownlint-cli2` options file into the `okfit.toml` tables that lint the same way. `MarkdownImportError` says why a file has none.

## Bug Fixes

* A fix from a profile's check that would change `verified`, `generated` or a recorded digest is refused by `applyFixes` instead of written.
