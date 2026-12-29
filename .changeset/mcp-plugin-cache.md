---
"@okfit/mcp": minor
---

## Breaking Changes

* `ServerLayer` needs a `PluginResolver`. A program that builds the server itself provides `configServicesLayer({ builtins: BUILTIN_PLUGINS })` from `@okfit/engine`, which has it. The `okfit-mcp` program needs no change.

## Bug Fixes

* The MCP server finds a plugin that `okfit plugins install` downloaded. It looked in `node_modules` only, so in a project without a `package.json` it reported the plugin as not installed and answered without its types, tags and profile. The CLI and the editor were not affected.
