---
"@okfit/lsp": minor
---

## Breaking Changes

* `EditTarget` gains a required `file`, the concept's bundle-relative path. Code building an `EditTarget` by hand must supply it
* `RootSession` gains a required `shapeOf(file, text)`, which answers the document's shape and the edit that inserts each missing section. Code implementing a `RootSession` must supply it

## Features

* A `shape-section-missing` diagnostic offers the quick fix `Insert section "<Name>"`, which adds the empty section where the type's shape orders it. In a read-only bundle the action is disabled and says why
