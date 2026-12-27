---
"@okfit/engine": patch
---

## Bug Fixes

* A settle or submit that runs longer than 15 minutes keeps the checkout's lock, `okfit-settle.lock`, until it ends. Another run could take the lock over and work in the same checkout beside it
