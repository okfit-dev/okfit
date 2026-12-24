---
"@okfit/ai-plugins": minor
---

## Features

* The session-start text names the CLI command beside each MCP tool it asks for: `okfit context --format json` for `describe_vocabulary`, `okfit query list|get|neighbors` to read, `okfit validate` for `validate_bundle` and `okfit stale` for `stale_report`. A subagent whose `tools:` list leaves the okfit tools out is told what to run instead.
* `okf-authoring` names the same commands wherever it asks for an MCP tool.

## Documentation

* The README lists the MCP tools another plugin adds to an agent's `tools:` list when that agent edits a bundle.
