---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The access guard also protects a read-only checkout when the session was started inside it and the checkout has no okfit config of its own. The session-start text names the checkout there and no longer suggests `okfit init`.
