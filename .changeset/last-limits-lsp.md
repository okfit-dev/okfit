---
"@okfit/lsp": patch
---

## Bug Fixes

* A bundle that one workspace folder mounts read-only stays read-only when the config of that folder stops loading, until it loads again or the folder is closed. The reason names the folder
* A config change that makes a bundle read-only applies as soon as the config is read, with no short time in which an edit can still pass
