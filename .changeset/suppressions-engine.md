---
"@okfit/engine": minor
---

## Features

* A comment in a file suppresses a lint finding there: `<!-- okfit-disable-next-line broken-links -- why -->`, `okfit-disable` up to `okfit-enable`, or `okfit-disable-file`. Name one or more codes, or a namespace such as `markdown/*`. Conformance errors cannot be suppressed.
* `suppression-unused` reports a code in such a comment that suppressed nothing, and `suppression-invalid` a comment with no code or with one that cannot be suppressed. Both default to `warn`, set by `suppression_unused` and `suppression_invalid` in `[lint]`.
