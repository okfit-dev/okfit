---
"@okfit/core": minor
---

## Features

* `[markdown] files` and `exclude` in the config name Markdown files outside every bundle, relative to the project root.
* `file` is a new kind for `[overrides.<id>] kinds`: a Markdown file outside every bundle.
* A document check may declare `documents: "all"` when it is true of any Markdown file.
* An `okfit-disable` comment that names an unknown code is reported as naming "no lint code here", since the comment may stand in a file outside every bundle.
