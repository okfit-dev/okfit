---
"@okfit/profiles": minor
---

## Features

* `software-project/publication-drift` reports a page rendered from a concept of another mounted bundle, written `name:path` in `x-okfit-renders`, when that concept's body changed or was never stamped. The message names the source as the page wrote it. A page that was silent before can get this warning; re-render it, then run `okfit sync --publication`.
