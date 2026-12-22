---
"@okfit/lsp": patch
---

## Bug Fixes

* An unreadable local config file is now a diagnostic on that file. It used to reach the log only
* A bundle set that cannot be built because a bundle's config or a directory cannot be read is now a diagnostic on the project config, when the folder has one, and its message names the path. It used to reach the log only
* The message of a failed read says which phase failed: reading the project config, reading the local config file, or building the bundle set
