---
"@okfit/engine": patch
---

## Performance

* Reference ranges, migration finding ranges and the fallback range given to a diagnostic without one are built from the document's line index instead of rescanning the file text per range. The ranges are identical.
