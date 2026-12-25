---
"@okfit/core": minor
---

## Features

* `cited_concept_missing` in `[lint]` (code `cited-concept-missing`, default `off`) reports a concept that cites another by its id in a code span, such as `decisions/some-name`, when the bundle has no such file. Only a span that is exactly an id below a top-level directory of concepts counts.
