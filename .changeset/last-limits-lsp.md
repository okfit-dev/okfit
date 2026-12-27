---
"@okfit/lsp": patch
---

## Bug Fixes

* A bundle that one workspace folder mounts read-only stays read-only when the config of that folder stops loading, until it loads again or the folder is closed. The reason names the folder
* A bundle that one workspace folder mounts read-only stays read-only when the bundle's own config is broken
* The text of a mounted bundle is still shown as another repository's while the config of the folder that mounts it does not load
* A config change that makes a bundle read-only applies as soon as the config is read. A command that is already running is refused, and sends no edit
