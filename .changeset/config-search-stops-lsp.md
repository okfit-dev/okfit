---
"@okfit/lsp": minor
---

## Breaking Changes

* The language server looks for the config of a workspace folder no higher than the root of the git repository that holds the folder. A config above the repository is no longer used.
