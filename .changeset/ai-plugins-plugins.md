---
"@okfit/ai-plugins": minor
---

## Breaking Changes

### The guard no longer holds back permission for profile code

okfit has no command that grants a repository's code any more, so the hook that kept an agent from running it is gone, and so is the line about held code at the start of a session. okfit now runs the plugins a config declares.

**Migration:** declare what was in `[bundle.profile]` as `[plugins.<name>]` in `okfit.toml`, and rename `[lint.software-project]` to `[lint.okfit]`. Review a change to `[plugins]` as you would review a new dependency. The guards for read-only bundles, secrets and `okfit verify` are as they were.

## Documentation

* The `okf-config` skill describes `[plugins.<name>]`, `load_plugins`, `okfit plugins install` and what to write for each old form.
