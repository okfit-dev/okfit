---
"@okfit/cli": minor
---

## Features

* `okfit context` says why a check cannot run: the text prints `check <id>: unavailable (<reason>)`, and the JSON entry in `checks` carries `reason`. No built-in check is unavailable today.
* The `source` of a finding, a check and a code in JSON output is documented as an open string. Its values today are `core.conformance`, `core.lint`, `profile`, `migrate` and `markdown`, and a script that reads the output must accept one it does not know. No check reports `markdown` yet.
