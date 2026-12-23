---
"@okfit/engine": minor
---

## Features

* okfit runs markdownlint's 53 rules over every Markdown file of a bundle: concepts, `index.md`, `log.md` and the rest. Every rule is off until you set one in `[lint.markdown]`, such as `line_length = "warn"`, or all of them with `default = "warn"`. A finding has the code `markdown/<rule>`.
* An edit reruns the rules for the edited file only, and a config edit reruns them only for the files whose rules it changes.
