---
"@okfit/mcp": minor
---

## Features

* Every answer names the root it was read from, so an agent that works in another git worktree sees that an answer is not about its own files. `list_concepts`, `get_concept`, `concept_neighbors`, `lint_text`, `apply_migration_fixes` and a `stale_report` for one bundle carry `project_root` and `bundle_root`, and so does the error for an id that names no concept. A refusal to choose a bundle carries `project_root`. The `okf://index` and `okf://concept/<id>` resources carry both in `_meta`, and the message of a read that fails ends with them.
* The server's instructions are shorter, so a client that cuts them shows more of the rules.
