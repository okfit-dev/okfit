---
"@okfit/lsp": minor
---

## Breaking Changes

* `RootSession` gains a required `fixesIn(file, text)`, which answers the diagnostics of a text that carry a fix. Code implementing a `RootSession` must supply it

## Features

* A `shape-section-missing` diagnostic offers the quick fix `Insert section "<Name>"`, which adds the empty section where the type's shape orders it. In a read-only bundle the action is disabled and says why
