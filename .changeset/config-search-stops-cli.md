---
"@okfit/cli": minor
---

## Breaking Changes

* Every command that reads a config stops looking for it at the root of the git repository it runs in. A config above the repository, such as `~/okfit.toml`, is no longer used from inside it, and a command run in a mounted checkout with no config no longer takes the config of the project around it. Outside a repository nothing changes. Migrate a config shared by several repositories to `$XDG_CONFIG_HOME/okfit/config.toml`, or name it with `--config`.
* `okfit init` in a repository that lies inside another project no longer prints the note that the new config shadows that project's, because it does not.

## Features

* `okfit init` run inside a declared checkout says so on stderr, naming the checkout and the config that declares it, as the other commands do.
