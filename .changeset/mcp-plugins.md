---
"@okfit/mcp": minor
---

## Breaking Changes

### `describe_vocabulary` names plugins

`profile_source` is gone. `profile_plugin` and `profile_description` describe the profile, and `plugins` lists every plugin with its `origin`, `version`, `state` and, when it did not load, the `reason`. Each type and tag has a `plugin`, and its `origin` is `plugin` where it was `profile`.

**Migration:** read `profile_plugin` and `plugins` where you read `profile_source`.

### The server runs the plugins a config declares

There is no permission step any more. In your config, declare what was in `[bundle.profile]` as `[plugins.<name>]`, and rename `[lint.software-project]` to `[lint.okfit]`. Set `load_plugins = false` in your user-level config if no project may run a plugin.

## Features

* `list_bundles` and `okf://bundles` give the `plugins` of each bundle with their `state`.

## Performance

* A reference path in a config that ends in a very long run of slashes no longer holds the server up.
