---
"@okfit/cli": minor
---

## Breaking Changes

* The package exports `CLI_VERSION` alone, beside `main` at `@okfit/cli/main`. The command tree, the text renderers and the usage errors are internal: the interface is the command line, and the programs behind it and the schemas of its JSON output are in `@okfit/engine`.
