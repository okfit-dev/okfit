---
"@okfit/lsp": minor
---

## Breaking Changes

### The server runs the plugins a config declares

There is no permission step any more, and `profile-code-skipped` with its data for a quick fix is gone. A workspace the editor does not trust still runs no plugin.

**Migration:** declare what was in `[bundle.profile]` as `[plugins.<name>]`, and choose its profile with `profile = "<name>/<profile>"`. Rename `[lint.software-project]` to `[lint.okfit]`. Set `load_plugins = false` in your user-level config if no project may run a plugin.

## Features

* An edit to the module of a plugin takes effect without a restart. A plugin whose new text does not load keeps its last good version, and `plugin-unloadable` says why on the config file.
* A plugin whose file does not exist yet is loaded when you create it. So is a package once it is installed in the project's own `node_modules`, or downloaded with `okfit plugins install`.
