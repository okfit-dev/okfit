---
"@okfit/cli": minor
---

## Features

* okfit runs markdownlint's 53 rules over every Markdown file of a bundle: concepts, `index.md`, `log.md` and the rest. Every rule is off until you set one in `[lint.markdown]`, such as `line_length = "warn"`, or all of them with `default = "warn"`. A finding has the code `markdown/<rule>`.
* `[markdown.rules.<rule>]` holds a rule's settings under markdownlint's own names, and `[overrides.<id>]` changes levels and settings for some of the files.
* markdownlint's comments, such as `<!-- markdownlint-disable-next-line MD013 -->`, are honoured. okfit reads no markdownlint config file.
* `okfit context` lists the check, as `check markdown: disabled-by-config` while every rule is off.
