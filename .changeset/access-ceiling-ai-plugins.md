---
"@okfit/ai-plugins": minor
---

## Features

* The access guard denies a write into a bundle whose own `okfit.toml` says `[bundle] access = "read"`, inside a read-write checkout too, and names that file as the reason. It notices when the file changes, and when such a bundle appears later: a checkout mounted during the session, a new bundle in it, or one that a branch switch brings back.
* The session-start text names each bundle that its own config makes read-only.
