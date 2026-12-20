---
"@okfit/cli": patch
---

## Bug Fixes

* A check that fails the same way for every document (git unreachable, a held `index.lock`) is printed once, on the first document, with `(and N more documents)`, instead of once per document. The fold happens after `okfit validate` narrows the report to the documents you asked about, so a run on one document still shows it the failure.
* With `--format json`, the `diagnostics` array is shorter for such a failure: the folded entry stands for every document, its `message` ends `(and N more documents)`, and the summary counts follow the folded list.
* The check run by `okfit init` after it scaffolds a bundle folds the same way. It was the one reporting path that printed them unfolded.
