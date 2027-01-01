---
"@okfit/engine": patch
"@okfit/cli": patch
"@okfit/mcp": patch
"@okfit/lsp": patch
---

## Bug Fixes

* A mistake under `[plugins]` in a user-level or system config, such as a name with a space in it, no longer stops okfit in every project on the machine. Only a project's config declares plugins, so okfit does not read that table and reports it once as ignored (`config-misplaced-key`). Any other mistake in such a file still fails the run.
* A long error from a plugin keeps its start and its end and loses its middle. It lost its end before, where the cause often stands.
* A plugin with many problems has as many of them named in full as fit, and the rest counted (`and 14 more`).
