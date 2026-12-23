---
"@okfit/core": minor
---

## Features

* A type with no scaffold body of its own takes one from its shape: `Scaffold.of` writes the title, then the heading of each section the shape requires, in order. A declared `body` still wins, and a type with no shape keeps the title alone.
