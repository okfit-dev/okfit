---
"@okfit/lsp": patch
---

## Bug Fixes

* When a config file or the project directory cannot be read, the error is now a diagnostic on that path. Permission errors used to reach the log only
* The message says which phase failed: reading the project config, reading the local config file, or building the bundle set
