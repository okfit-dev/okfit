---
"@okfit/engine": minor
---

## Breaking Changes

* The search for a project config stops at the root of the git repository that holds the start directory: the nearest directory with a `.git` directory or file. A config above the repository is no longer found by `buildConfigLayer` or `provideConfig`. Outside a repository the search still goes up to the filesystem root. Migrate a config shared by several repositories to `$XDG_CONFIG_HOME/okfit/config.toml`, or name it with `--config`.
