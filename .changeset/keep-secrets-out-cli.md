---
"@okfit/cli": minor
---

## Features

* `okfit sync --staged` looks for secrets in the staged Markdown files before it writes anything. One at `error` exits `1` with nothing stamped, so a pre-commit hook that runs it stops the commit. It needs `@betterleaks/sdk`; without it the run says secrets were not checked and goes on.
