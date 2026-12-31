---
"@okfit/engine": patch
---

## Bug Fixes

* `MountPlumbing.mount` can add a submodule that follows a branch other than the remote's default. The add failed, because git fetched only the default branch. Such a submodule now gets the full history when it is added, and one on the default branch still gets one commit.
