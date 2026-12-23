---
"@okfit/engine": minor
---

## Features

* A run over a bundle set reports `private-concept-named` when a `CLAUDE.md`, `AGENTS.md` or `README.md` outside every bundle names a concept of a private bundle: by a link, an `@path` import, a named reference or an id in a code span. The finding gives the file and the range, and never what was named. Resolved bundles and checkouts, and the context and bundles reports, carry `private` when it is true.
