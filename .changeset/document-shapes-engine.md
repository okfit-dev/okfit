---
"@okfit/engine": minor
---

## Features

* The engine runs core's `shape` check. An edit of one document reruns it for that document only; an edit of a shape reruns it for every document of the bundle. It runs whether or not profile code is allowed
* `Engine.shapeOf(root, file, text)` answers the shape a document's type declares and, for each required section the text lacks, the edit that inserts it (`DocumentShape`, `MissingSection`)
* `okfit context` and the MCP tool `describe_vocabulary` list two more checks, `shape` and the planned `shape-words`
