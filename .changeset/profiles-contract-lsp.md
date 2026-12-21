---
"@okfit/lsp": minor
---

## Breaking Changes

### Renamed lint codes

`publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` are published as `software-project/<code>`, with no aliases, and a diagnostic's `data.source` for them is `profile`. A client or a config that names the old codes must change.

**Migration:** move `[lint] publication_drift` and `publication_orphan` to `[lint.software-project]`. The old keys are ignored, and the server reports each as `config-unknown-key` on the config file, naming the new home.

### Profile code is held until the user grants it

A profile named by `path` or `package` runs its code only when the project's config says `[profiles] allow_code = true` and the user has granted the repository with `okfit trust`. Until then the diagnostic `profile-code-skipped` (info) appears on the config file, with the reason and the command in its `data.held` (`reason` and `remedy`). Profiles that ship with okfit and profiles without a code module are not affected.

The server also reads `initializationOptions.workspaceTrusted`. Absent or `true` means trusted; any other value (`false`, `"false"`, `0`, `null`) holds the code of every profile that is not built in, whatever the project's config says. A client for an editor with a restricted mode should send its trust state.

**Migration:** run `okfit trust` in the repository, or set `OKFIT_TRUSTED_ROOTS` in the server's environment, to run the code of a profile you have reviewed. The server never grants.

## Features

* A profile loaded from a path or a package is read again when its manifest or entry module changes, with no restart, and its findings (unloadable, contract unsupported, code skipped) appear on the config file. A profile that fails to load again keeps the last good one in force. The server asks a client that can register file watchers by relative pattern to watch those files, and a burst of change events is read once.
* The server reads the user's profile-code grants, the same ones the CLI and the MCP server read, and watches the grants file, so `okfit trust` or `okfit untrust` takes effect while the editor is open.
