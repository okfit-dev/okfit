---
"@okfit/core": minor
---

## Features

* `Facts.MarkdownSettings` names the settings of each markdown rule for one file: `[markdown.rules.<rule>]` with the matching overrides merged over it. It is not among the facts a profile's code may read
* `OkfitConfig.scopedMarkdownSettings` and `markdownSettingsAt` resolve those settings from a config
