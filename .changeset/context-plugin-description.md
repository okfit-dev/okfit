---
"@okfit/engine": minor
"@okfit/cli": minor
"@okfit/mcp": minor
---

## Features

* `okfit context` and the MCP tool `describe_vocabulary` say what each plugin is for. Each entry of `plugins` has a new `description`, the plugin's own, and `null` when it gives none or did not load.

## Bug Fixes

* A bare `[bundle] profile` that one of the project's plugins has is now reported once, by the finding that says how to write it (`"house/notes"` for `"notes"`). The `unknown profile` warning on stderr no longer appears beside it.
