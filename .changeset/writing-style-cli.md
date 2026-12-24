---
"@okfit/cli": minor
---

## Features

* `okfit lint` and `okfit validate` report `style-sentence-length` and `style-avoid` in a bundle that selects a writing style with `[bundle] style`, for example `plain` of the software-project profile.
* `okfit context` prints what the selected style asks for, as a `style:` block and as `style` in JSON.
* `shape-section-words` is reported for a section with fewer words than its shape's `min_words`.
