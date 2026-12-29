---
"@okfit/core": minor
---

## Breaking Changes

### `Plugin` replaces `Profile`

`Profile`, `ProfileHeader`, `ProfileManifest`, `ProfileCode` and the `ProfileApi`, `ProfileContract`, `ProfileModule`, `ProfileRegister`, `ManifestProblem`, `ProfileCodeDefaults`, `NamespacedName` and `LintProfile` types are gone.

**Migration:** read a plugin with `Plugin.decode`, and use `PluginDefinition`, `PluginApi`, `PluginContract`, `PluginProblem`, `CodeDefaults`, `NamespacedCode` and `KnownPlugin`. To write a plugin, use `@okfit/sdk`.

### The config schema has `[plugins.<name>]` and `load_plugins`

`bundle.profile` is a string only, and `[profiles]` is gone. In your config, declare the plugin in `[plugins.<name>]`, write `profile = "<plugin>/<profile>"`, and use `load_plugins = false` in place of `allow_code = false`. The `registry` of a plugin is an `http` or `https` URL with no user name, password, query or fragment. An old config still decodes, and `config-unknown-key` says what to write for each old form.

## Features

* New lint codes `plugin-unloadable`, `plugin-contract-unsupported`, `plugin-not-loaded` and `plugin-definition-clash`. The `profile-*` codes about loading are gone, so remove them from `[lint]`.
