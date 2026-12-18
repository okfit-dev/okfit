---
"@okfit/engine": patch
---

## Bug Fixes

* The git revision that keys cached check results is now read whole from the repository the bundle sits in. Inside a git hook, an exported `GIT_DIR` could make `HEAD` come from another repository.
* Switching to another branch at the same commit now reruns the checks that read git
