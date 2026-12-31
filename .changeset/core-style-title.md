---
"@okfit/core": minor
---

## Features

* `Style.avoid` also reads the `title` and `description` of a concept's frontmatter. `DocumentProse` has them as `fields`, each a `ProseField` with its own `sourceRange`. A finding points at the word, or at the whole value when the value is folded or escaped.
