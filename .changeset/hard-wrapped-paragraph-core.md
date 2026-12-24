---
"@okfit/core": minor
---

## Features

* `hard_wrapped_paragraph` in `[lint]` (code `hard-wrapped-paragraph`, default `off`) reports a paragraph broken over several source lines where its reader sees no break. Its safe fix joins the lines, and is left out wherever the joined text is not known to render the same.
