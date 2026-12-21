---
"@okfit/core": minor
---

## Breaking Changes

### `publication-drift` and `publication-orphan` are no longer core lint codes

`LintCode` no longer contains `publication-drift` or `publication-orphan`, and the `[lint]` table no longer has the keys `publication_drift` and `publication_orphan`. Both codes belong to the `software-project` profile now and are `software-project/publication-drift` and `software-project/publication-orphan`. There is no alias for the old names.

**Migration:** replace a `switch` or comparison on the old codes with the namespaced ones. In a config file, move the two keys under `[lint.software-project]`; a key left under `[lint]` is ignored and reported as `config-unknown-key`.

```toml
[lint.software-project]
publication_drift = "off"
```

### A diagnostic's `code` is open to profile codes

`DiagnosticCode` is now a conformance code, a lint code or a profile code (`<namespace>/<name>`, `ProfileCode`). Code that matched the type exhaustively with a `switch` or a `Record<DiagnosticCode, ...>` needs a case for the profile form; `Profile.reportSource(code)` says where a code's findings are reported from (`core.conformance`, `core.lint` or `profile`). `Check.make` accepts a profile code among a check's `codes`; it used to refuse any code but a core one.

### `bundle.profile` can be a table

`OkfitConfig`'s `bundle.profile` is now a profile name or a table that sets exactly one of `path` and `package`. Code that read it as a string must handle the table. `OkfitConfig.lint` is now a `LintConfig`: core's keys plus one `[lint.<namespace>]` table per profile, where a profile's codes are set with each hyphen written as an underscore.

## Features

### The public profile contract

A profile is a manifest, `okfit-profile.toml`, and an optional code module. `Profile.decodeManifest` reads the manifest strictly and returns the problems it finds, one per line; `ProfileManifest`, `ProfileHeader`, `ProfileApi`, `ProfileModule` and `ProfileRegister` describe what a profile provides and receives. A manifest names the profile and the contract major it was written for, and may declare concept types, tags, lint defaults, its own codes, its checks, docs presets and the layout `okfit init` creates. Its code module's default export is `register(api)`, which returns the profile's checks. A profile's codes and checks are namespaced by its name, so two profiles never collide, and the names a profile may not take are reserved (`Profile.isReservedNamespace`).

The contract carries a version. `Profile.CONTRACT` gives the current and the supported majors, and an okfit that meets a profile written for a newer one refuses it as `profile-contract-unsupported`, before it reads the rest of the manifest.

### Concept scaffolds

A type may declare `[types.<Name>.scaffold]`: the options a new concept takes, the frontmatter, the body and the file it is written to, with `{option}` placeholders. `Scaffold` renders it, `ScaffoldDeclaration` and `ScaffoldOption` are its schemas, and a type whose scaffold cannot be built is reported as the new `scaffold-invalid` warning. A scaffold may never set `type`, `generated`, `verified` or the integrity key, and an option value placed in a file name may not hold a `/` unless the option is `kind = "path"`. A field declaration also takes `list = true` for a value that is a list or a structure, which a scaffold leaves to the author.

### Profile code lint codes and settings

* `profile-unloadable` (error) and `profile-contract-unsupported` (error) report a profile that was refused; `profile-code-skipped` (info) reports a profile whose code did not run and says why.
* `[profiles] allow_code` and `[checkouts.<name>] trusted` are the config's two switches for the code of a profile that is not built in. Both default to `false`, and a `false` wins wherever it is written; a user-level or system config can only withhold. The keys alone run nothing, because the user must also grant the repository (see `@okfit/engine`).
* A profile may default only the core codes that are about a bundle's content (`PROFILE_MAY_DEFAULT`); a key about trust, provenance, confinement or config is refused, naming the code.
* `config-unknown-key` now also reports a key that okfit ignored under a table it knows (`[lint] brokn_links`), not only a top-level key. `OkfitConfig.lintCodeInfo` gives a lint code's default and description.
