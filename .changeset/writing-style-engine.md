---
"@okfit/engine": minor
---

## Features

* The writing style a bundle selects with `[bundle] style` sets the levels of `style-sentence-length` and `style-avoid`: above the profile's `[lint]`, below the project's `[lint]` and the overrides. Each bundle is judged by the style of its own config.
* `shape-section-words` is reported.
* A concept's prose is built when a check first looks at it and kept until the document changes. A bundle that selects no style and sets no `min_words` builds none.
* The context envelope has `style` (`name`, `description`, `guidance`) when a style is selected. The type is `ContextStyle`.
