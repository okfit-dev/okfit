---
"@okfit/engine": patch
---

## Bug Fixes

* A failure in an engine step names the call that asked for the step, and no longer the span the engine was built in.
* Bundles of one set that name the same unknown profile are warned about once in a resolution, not once per bundle.
