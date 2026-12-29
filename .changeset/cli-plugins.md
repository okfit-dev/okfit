---
"@okfit/cli": minor
---

## Breaking Changes

### A profile from outside okfit is now part of a plugin

A project declares plugins in its config, and a bundle chooses a profile of one of them. okfit no longer reads an `okfit-profile.toml`, a `[bundle.profile]` table or `[profiles]`. `okfit validate` reports each old form as `config-unknown-key` and says what to write.

**Migration:** export the plugin from a module with `definePlugin` of `@okfit/sdk`, and change the config from

```toml
[bundle.profile]
path = "tools/recipes"
```

to

```toml
[plugins.recipes]
path = "tools/recipes.js"

[bundle]
profile = "recipes/cookbook"
```

* Delete `[profiles] allow_code = true`. Write `load_plugins = false` at the top of the config in place of `[profiles] allow_code = false`. The old `false` still keeps every plugin off.
* Rename `[lint.software-project]` to `[lint.okfit]`. The codes `software-project/<name>` are now `okfit/<name>`.

### Declaring a plugin runs its code

`okfit trust`, `okfit untrust` and `OKFIT_TRUSTED_ROOTS` are gone. okfit runs the plugins a config declares, with your permissions, in a repository you just cloned too.

**Migration:** remove these commands and the variable from your scripts. Read `[plugins]` before you run okfit in a repository you do not know, or set `load_plugins = false` in your user-level config. A mounted repository's plugins still run only when its `[checkouts.<name>]` says `trusted = true` or your project declares the same package at the same version. Outside any git repository, a config found in a directory above runs none, unless you name it with `--root` or `--config`.

### `okfit context --format json` has a new shape

`profile_source` is gone. `profile_plugin`, `profile_description` and `plugins` say which plugin the profile is from and what became of each plugin. The `origin` of a type or a tag is `plugin` where it was `profile`.

## Features

### `okfit plugins install` downloads declared plugins

A project with no `node_modules` can now use a plugin from npm. The command downloads each `package` in `[plugins.<name>]` at its exact `version` into okfit's own cache, and checks it against the registry's hash. It runs no script of the package and no plugin.

```bash
okfit plugins install
```

* It is the only command that downloads. A copy in `node_modules` comes first.
* It uses your own npm settings and credentials and never the project's `.npmrc`. Set `registry` in the plugin's table for another registry.
* A package that has `dependencies` is refused. Add it with your package manager.
* `--force` downloads again a package okfit already has, also one whose code crashes okfit.
* It exits `1` when a package could not be downloaded.

### Plugins from files and packages

* A plugin can be a file of the project (`path`, a `.ts` file included) or an npm package (`package`, with an optional exact `version`), and a bundle can use several.
* `types` and `tags` in `[plugins.<name>]` bring definitions from a plugin whose profile the bundle did not choose, and `style = "<plugin>/<style>"` takes its writing style.
* A promise that a plugin leaves rejected does not cost you the report. It is one line on stderr, and the exit code stays the report's.
* New codes: `plugin-unloadable`, `plugin-contract-unsupported`, `plugin-not-loaded` and `plugin-definition-clash`. The `profile-*` codes about loading are gone.

## Bug Fixes

* `okfit bundles submit` and `okfit bundles settle` no longer take over the lock of a run that is still going on another host, such as a container that shares the checkout. The checkout is `busy` instead.

## Performance

* A path or URL in a config that ends in a very long run of slashes no longer holds okfit up.
