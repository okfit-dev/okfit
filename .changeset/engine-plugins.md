---
"@okfit/engine": minor
---

## Breaking Changes

### `PluginResolver` replaces `ProfileResolver`

`ProfileResolver`, `loadProfile`, `ProfileRejected`, `profileLabel` and the types about where a profile came from are gone, with every export about grants (`ProfileGrants`, `GrantOverride`, `HeldReason`, `profileCodeTrust`, `trustEnvelope` and the rest) and `ProcessOwner`.

**Migration:** give the plugins your program ships to `PluginResolver.layer({ builtins })`, for example `BUILTIN_PLUGINS` of `@okfit/profiles/builtin`. Read `composition` on a bundle's entry for its definitions, codes, checks and plugins. Delete code that looked up or wrote a grant.

### Declared plugins run without a permission step

Resolving a config runs the plugins it declares, except those of a config found in a directory above, outside any git repository, that nobody named. A program that must run none sets the `HostRestriction` reference, as the language server does for an untrusted workspace.

### The context output has a new shape

`profile_source` is gone from what `okfit context` and `describe_vocabulary` give. `profile_plugin`, `profile_description` and `plugins` replace it, and the `origin` of a type or a tag is `plugin` where it was `profile`.

## Features

* A project can declare several plugins, from files and npm packages, and use the types, tags, styles and checks of all of them together.
* A plugin whose changed text does not load keeps its last good version in a running process. A failed import is tried again at the next resolution.
* `configServicesLayer` and `PluginResolver.layer` take `onPluginCode`, called before the code of a plugin may run. `pluginErrorText` gives one clean line, with no absolute path, for what that code threw or rejected with.
* `installPlugins` downloads the declared packages into okfit's own cache and gives a `PluginInstallRow` for each, or fails with `UnknownPluginError`. Give it a config resolved under `withoutPluginCode`, which finds the plugins and runs none, and provide `CheckoutLockProcess` so that the lock of a killed install on the same host is taken at once. `PluginResolver` looks in that cache after `node_modules`: `configServicesLayer` sets it up, and `PluginResolver.layer` takes it as `cache`.
* `PluginOutcome.place` says where a package came from, and `PluginSources.elsewhere` is the second path to watch for one that is missing.
* `withoutTrailingSlashes` drops the slashes at the end of a path or a URL in linear time.

## Bug Fixes

* A checkout's lock records the host as well as the process id, through the new optional `host` of `CheckoutLockProcess`. A container and its host that share a checkout no longer take each other's fresh lock.

## Performance

* A path or URL in a config that ends in a very long run of slashes no longer holds the engine up.
