---
"@okfit/cli": minor
---

## Features

* `okfit validate` and `okfit lint` warn about invisible characters in a Markdown file with `markdown/no-invisible-characters`. A bundle that holds one gets a new warning; set `[lint.markdown] no_invisible_characters` to change its level. An `okfit-disable-file markdown/*` comment in a bundle that sets no Markdown levels can now draw `suppression-unused`, because one rule of the family is on.
