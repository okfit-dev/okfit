---
"@okfit/engine": minor
---

## Features

* `repositoryFiles`, `lintRepository` and `fixRepository` list, judge and fix the Markdown files outside every bundle that the project's config names with `[markdown] files`. Without that key nothing is listed and git is not asked.
* `repositoryLinter` and `textLinter` judge a Markdown text by the project's or a bundle's markdown rules, with no disk or git.
* `[markdown] files` and `exclude` in a mounted bundle's config or a user-level one are ignored and reported as `config-misplaced-key`.
* The JSON report has an optional `repository`, and `lint_fixes` one too, when a run covered such files.
