---
"@okfit/ai-plugins": minor
---

## Features

* Without the MCP tools, an agent now reads the one concept type it is about to write with `okfit context --type <Type>`. The session-start text, the `okf-authoring` skill and the `okf-docs` agent sent it to the whole `okfit context --format json` before, which is about 73,000 characters for a software project; one type is about 1,000.
* In a project that only mounts bundles, the session-start text tells an agent to list a bundle's types with `okfit context --bundle <name>` first.
* The plugin expects `@okfit/cli` 0.33.0 or newer, the first release with `--type`. With an older one, the session-start text says to update it.
