---
"@okfit/lsp": patch
---

## Bug Fixes

* A page of a bundle mounted from outside the workspace folder gets its diagnostics, hover, links and definitions when it is opened. Before, the server only looked at mounts inside the folder.
