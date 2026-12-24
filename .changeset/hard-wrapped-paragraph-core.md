---
"@okfit/core": minor
---

## Features

* `hard_wrapped_paragraph` in `[lint]` (code `hard-wrapped-paragraph`, default `off`) reports a paragraph broken over several source lines where its reader sees no break. Its safe fix joins the lines. A paragraph gets none where GitHub, markdown-it, a linter's comment or a script without spaces between words is known to tell the lines apart.
