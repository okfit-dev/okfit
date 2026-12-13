---
"@okfit/engine": patch
"@okfit/cli": patch
"@okfit/mcp": patch
"@okfit/lsp": patch
---

## Maintenance

Failure messages keep what git printed on `@effected/git` 0.47, which no longer puts git's stderr on an error's `message`. A mount, settle or submit failure, a project-root git error, the JSON error envelope and the CLI, MCP and LSP failure lines read the error's output where the kit now offers it, so they say what they said before, scrubbed as before.
