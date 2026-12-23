---
"@okfit/engine": minor
---

## Features

* The engine supplies `Facts.MarkdownSettings` to a check that reads it. An edit of the settings or of an override reruns its readers only for the files where a setting changes. No built-in check reads it yet, so no report changes

## Performance

* An edit of `[lint]` or `[overrides]` reruns a document check only for the files whose levels it changes. It used to rerun the check for every document. With a `kinds` override, a file that stops being a concept reruns itself only
