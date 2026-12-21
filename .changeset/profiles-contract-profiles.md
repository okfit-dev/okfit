---
"@okfit/profiles": minor
---

## Breaking Changes

### `software-project` is a profile on the public contract, and the old profile API is removed

The `software-project` profile is now written like any other profile: a manifest plus a code module. The profile registry that was specific to this package is gone, along with the types around it. These names are no longer exported from `@okfit/profiles`:

* `Profiles`, `PROFILE_NAMES` and `ProfileName`
* `Profile`, `ProfileDiagnostic` and `ProfileDiagnosticCode`
* `Layout`, `LayoutDirectory`, `DocsPreset` and `SurfaceTemplate`
* `Publications.check`

**Migration:** reach the profile through its subpaths. `@okfit/profiles/software-project` exports the `manifest` and, as its default export, the `register` function of its code module. `@okfit/profiles/builtin` exports `BUILTIN_PROFILES`, the list a front end hands to the engine's `ProfileResolver.layer({ builtins })`. The profile's shape types now live in `@okfit/core` (`ProfileManifest`, `ProfileRegister`). `Publications.resolveRef` and `Publications.rendersOf` are unchanged.

### Five lint codes are renamed, with no aliases

| Before | Now |
| :--- | :--- |
| `publication-drift` | `software-project/publication-drift` |
| `publication-orphan` | `software-project/publication-orphan` |
| `project-missing` | `software-project/project-missing` |
| `project-multiple` | `software-project/project-multiple` |
| `project-not-at-root` | `software-project/project-not-at-root` |

The check that raises the two `publication-*` codes is now `software-project/publications`, and the `project-*` codes belong to `software-project/project`. The three `project-*` codes can now be configured like any other: set them in `[lint.software-project]`, with each hyphen written as an underscore.

Findings with these codes are reported with source `profile`; the two `publication-*` findings were `core.lint` before.

**Migration:** rename the codes wherever you match on them. A `[lint] publication_drift` or `publication_orphan` key is no longer read, and `okfit validate` warns `config-unknown-key` naming the new home; move it to `[lint.software-project]`. Replace `publications` with `software-project/publications` wherever you name the check, such as the engine's `disabledChecks` option.

## Features

* The profile ships a `Project` scaffold, so `okfit init` and `okfit new Project` write `project.md` from the profile's own template, and its `Publication` type marks `x-okfit-renders` as a list.
* `@okfit/profiles/builtin` and `@okfit/profiles/software-project` are new subpaths of the package.
