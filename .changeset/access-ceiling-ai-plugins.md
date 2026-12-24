---
"@okfit/ai-plugins": minor
---

## Features

* The access guard denies a write into a bundle whose own `okfit.toml` says `[bundle] access = "read"`, inside a read-write checkout too, and names that file as the reason. It notices when the file changes.
* The session-start text names each bundle that its own config makes read-only.
