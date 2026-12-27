---
"@okfit/cli": minor
---

## Performance

* okfit starts about three times faster (`okfit --version` takes 0.15 s instead of 0.47 s), and `@okfit/cli` installs with no dependencies. The code it needs is inside the package, with its licence notices in `THIRD_PARTY_LICENSES.txt`.
* `okfit query get`, `query neighbors`, `verify` and `mv` find the bundle that holds an id by its file, so with several bundles mounted they no longer read them all to find it.
