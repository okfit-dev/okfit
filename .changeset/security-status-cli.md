---
"@okfit/cli": minor
---

## Features

* `okfit context` says what is checked in the project and what is not: a `security:` block in its text and a `security` object, the last key, in its JSON. Each bundle has its own line, with whether it is checked for secrets and why not. Every other key is as it was.
