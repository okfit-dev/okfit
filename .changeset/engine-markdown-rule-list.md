---
"@okfit/engine": minor
---

## Features

* The context envelope lists the Markdown rules that report in a bundle, with their settings and overrides, as `markdown_rules`.
* A name in `[lint.markdown]` or `[markdown.rules]` that is no rule is now `config-unknown-key`. A rule written by its number is told the name to use: `MD013 is written "line_length"`.
* `stampConcepts` refreshes the `generated` stamp of named concepts through the plan and write of `okfit sync`.
