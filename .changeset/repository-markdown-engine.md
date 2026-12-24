---
"@okfit/engine": minor
---

## Features

* `repositoryFiles`, `lintRepository` and `fixRepository` list, judge and fix the Markdown files outside every bundle that the project's config names with `[markdown] files`. Without that key nothing is listed and git is not asked.
* `repositoryLinter` and `textLinter` judge a Markdown text by the project's or a bundle's markdown rules, with no disk or git.
* `[markdown] files` and `exclude` in a mounted bundle's config or a user-level one are ignored and reported as `config-misplaced-key`.
* The JSON report has an optional `outside`, and `lint_fixes` one too, when a run covered such files.
* `isRepositoryFileTooLarge` says whether a text is past the size `lintRepository` reads.

## Bug Fixes

* On a disk that ignores case, a bundle or checkout whose config path is spelled in another case than its directory now holds its files. A bundle with `access = "read"` could be written through the other spelling.
* `lint --fix` refuses a file that is deleted before its write and goes on with the rest, and writes several files at once.
* A write that fails names the first three files already written and how many there are, instead of all on one line. The error still carries every name.
