---
"@okfit/lsp": minor
---

## Features

* A mounted bundle whose own `okfit.toml` says `[bundle] access = "read"` gets no edits: its actions are disabled with that file as the reason and commands into it are refused. A change of the key is picked up without a restart. A file of such a bundle that lies inside a writable one gets no edits either.
