---
"@okfit/cli": patch
---

## Bug Fixes

* `okfit bundles` no longer says `no commits yet` or `git config okfit cannot vouch for` about a checkout of `kind = "path"`, which is yours to configure. A managed checkout whose git config stops okfit from reading it now says `git state not read`.
* `okfit validate` over several bundles names each bundle by the same path in its heading and its count line.
