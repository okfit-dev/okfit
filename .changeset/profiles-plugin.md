---
"@okfit/profiles": minor
---

## Breaking Changes

### The profile is part of the plugin `okfit`

The entry point `@okfit/profiles/software-project` is gone, and its codes `software-project/<name>` are now `okfit/<name>`. `profile = "software-project"` in a config stays as it is.

**Migration:** import `okfitPlugin` or `BUILTIN_PLUGINS` from `@okfit/profiles/builtin`. In your config, rename `[lint.software-project]` to `[lint.okfit]`, and use the new code names in overrides and in comments that suppress a finding.
