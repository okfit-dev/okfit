---
"@okfit/engine": minor
---

## Features

* A checkout of a code repository now gives the bundle that repository has at home, governed by that repository's own config (`.okfit.toml`, `okfit.toml` or `.config/okfit.toml`) and with the repository as its project root. `BundleEntry.repositoryBundle` marks it, its access is always `read`, and `BundleReadOnlyError.codeRepository` says why. `belongsToCodeRepository` tells it from the project's own bundle.
* `collectSet` takes `{ listed, reported }`. Findings of a mounted code repository's bundle are counted in the new `uncounted` of its `bundles` entry, and not in `diagnostics`, unless `listed` is `true`. One that cannot be read does not fail `runSet`, `loadSet` or `runSetGraph`: it is a finding, or listed in `unread`.
* Every bundle that is not mounted says why: `BundleEntry.absence`, `absenceOf`, and `reason` in the JSON envelopes. A checkout that gives no bundle has `noBundles` (`no_bundles` in JSON).
* `policyOf` refuses to submit or settle a checkout that holds only a code repository's own bundle.
