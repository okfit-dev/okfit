---
"@okfit/engine": minor
---

## Performance

* An edit of `[lint]` or `[overrides]` reruns a document check only for the files whose levels it changes. It used to rerun the check for every document. With a `kinds` override, a file that stops being a concept reruns itself only
