---
"@okfit/profiles": patch
---

## Bug Fixes

* `software-project/publication-orphan` no longer reports a render source written `name:path`. The reference lints report it: `reference-undeclared`, `reference-missing` or `reference-not-mounted`. In a bundle that declares no references the finding drops from an error to the warning `reference-undeclared`, so `okfit validate` can exit `0` where it failed before. Set `reference_undeclared = "error"` in `[lint]` to keep the failure. Drift of a source in another bundle is not reported yet.
