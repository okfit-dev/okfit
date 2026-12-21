---
"@okfit/ai-plugins": minor
---

## Breaking Changes

### The plugin expects a CLI that has `okfit trust` and `okfit new`

The authoring skill creates concepts with `okfit new`, and the session-start line for held profile code names `okfit trust`. A project on an older `@okfit/cli` should upgrade it. The skill says to write the file by hand when the CLI does not know `new`, and the held-code line appears only when the CLI reports a held profile.

**Migration:** upgrade `@okfit/cli` to a release that has `okfit trust`, `okfit untrust` and `okfit new` together with this plugin. The skills and the agent that name lint codes now use the renamed ones, `software-project/publication-drift` and `software-project/publication-orphan`.

## Features

### The agent guard keeps agents from granting profile code

The PreToolUse guard denies a shell command that runs `okfit trust` and any command that assigns `OKFIT_TRUSTED_ROOTS`, in the spellings its shell parser resolves, in every project and whether or not the CLI can be asked. Only the user grants profile code. The denial tells the agent to give you the command in a `bash` code block. `okfit trust --list`, `--dry-run` and `--help`, and `okfit untrust`, are allowed, because they grant nothing.

### Held profile code is announced

The session-start hook adds one fixed line when a profile's code is held and a grant would lift it: the code is held on this machine, only the user can allow it, and here is the command to hand over.

### Skills

* The `okf-authoring` skill creates a concept with `okfit new <type> --set name=value`, so the file starts with the type's scaffold and `status: draft`, plus a `generated` block when the config sets `[actors] agent`.
* The `okf-config` skill covers `[bundle.profile]` as a table, `[profiles] allow_code`, `[checkouts.<name>] trusted`, grants and `OKFIT_TRUSTED_ROOTS`, and a profile's own lint codes in `[lint.<profile>]`.
* The `docs-render` skill and the `okf-publisher` agent name the renamed codes.
