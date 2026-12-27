---
"@okfit/mcp": minor
---

## Features

* `apply_generated_stamps` refreshes the `generated` stamp of the concepts you name, as `okfit sync --only generated` does. It has a dry run, refuses a read-only bundle and a concept with an uncommitted edit, never writes `verified`, and names the verified concepts it changed.
* `describe_vocabulary` lists the Markdown rules that are on, with their settings.
