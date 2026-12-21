---
"@okfit/engine": minor
---

## Breaking Changes

### Profile code never runs without a grant

A library consumer of `@okfit/engine` that provides no `ProfileGrants` and no `ProcessOwner` runs no profile code from a path or a package: the defaults fail closed and the profile's code is held. Built-in profiles and profiles without a code module are not affected.

**Migration:** a front end that wants such code to run provides `profileGrantsLayer` (or `profileGrantsFromFile`) and `ProcessOwner` (`processOwnerOf(process.getuid?.())`), and a `HostRestriction` when its host has its own notion of an untrusted workspace.

### Lint codes and check ids are renamed

`publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` are now `software-project/<code>`, and the check id `publications` is now `software-project/publications` (the `project-*` codes are raised by the new check `software-project/project`). There are no aliases. `okfit context` lists the checks under the new ids, and the `project-*` codes can now be configured in `[lint.software-project]`.

A finding with a profile's code is reported with source `profile`, so the two `publication-*` findings move from `core.lint` to `profile` in a run's output, and an error among them counts in `profileErrors` of the summary, not `lintErrors`. A profile's warnings and info count with core's, in `lintWarnings` and `lintInfo`.

An id in `EngineOptions.disabledChecks` that names an old check id is logged as a warning (`disabledChecks names no check`) and disables nothing.

**Migration:** rename the codes and the check id in your own code, in `disabledChecks`, and in any config you generate.

### Profiles are loaded profiles, and the services that resolve a config grew

* `BundleInputs.profile`, `ResolvedProjectConfig.profile` and `RunOptions.profile` are `Option<LoadedProfile>`, where they held a `Profile` from `@okfit/profiles`.
* `RunResult.profileDiagnostics` is a list of core `Diagnostic`s, where it was a list of `ProfileDiagnostic`s.
* `resolveProjectConfig` additionally needs `Digest`, `ProfileResolver`, `AppDirs`, `Xdg` and `Git` in its requirements, `resolveBundleSet` additionally needs `Digest` and `ProfileResolver`, and `EngineFolderServices` gains `ProfileResolver`. A caller provides `ProfileResolver.layer({ builtins })` with the list from `@okfit/profiles/builtin`, built once.
* `describeConfigStates` takes a third parameter, `BundleEntry.profileSources` is required, and `BundleEntry` gains `held` and `grant`.
* `ConfigRole` and the config source role gain `profile`, for the files a profile was loaded from.
* `CheckStatusEntry.status` gains `profile-code-disallowed` and `checkout-untrusted`.

**Migration:** build the resolver layer once, provide the extra services where you resolve a config, and read a profile's findings from `profileDiagnostics`.

## Features

### Profiles by path or package

A bundle's `[bundle.profile]` can name a profile with `path` (a directory holding `okfit-profile.toml`) or `package` (an npm package of the project). `loadProfile` is the one loader of every profile, built-in or not, and it refuses a profile whole with a plain line per problem (`ProfileRejected`). `ProfileResolver` resolves a name or a table, keeps the last good load of a profile that later fails to load, and reports each source (`ProfileSources`, `ProfileSourceNote`). A profile that resolves outside its repository is refused before it is read. Reads and imports are bounded: `MAX_MANIFEST_BYTES`, `MAX_MODULE_BYTES`, `PROFILE_IMPORT_TIMEOUT` and `PROFILE_IMPORT_LIMIT` (64 versions of one manifest's module per process, after which `profile-unloadable` says to restart).

### Profile code trust

Profile code runs only when the project's own config opts in and the checkout it comes from is trusted:

* `[profiles] allow_code` defaults to `false`, and `false` wins at every tier. A user-level or system config can only withhold, also under `--config`. A local overlay that git tracks, or that git cannot be asked about, grants nothing, and `--no-local` never lifts a refusal written there.
* `[checkouts.<name>] trusted = true` trusts the profile code of bundles in that checkout. A bundle in a nested repository no checkout declares is held.
* The project's config must lie inside the working repository, and the `.git` marker, the config file, the profile's manifest and its entry module must belong to the current user. A `.git` that is a link is no repository.
* Held profile code leaves the manifest in force, never imports the module, and reports one `profile-code-skipped` finding that says why and what to do.

### Per-user grants

A project's `allow_code = true` is not consent on its own: the user must also have granted the repository on this machine, in `<data dir>/profile-grants.json`. `planTrust` and `applyTrust` back `okfit trust`; `readGrants`, `recordGrant`, `removeGrant`, `removeAllGrants` and `pruneGrants` manage the file, which fails closed (a link, another owner, a group- or world-writable file or directory, a size over 256 KiB or malformed content grants nothing, and is never overwritten). A grant pins the digest of the manifest and entry module by default, so a later edit holds the code again as `grant-stale`; `track` follows edits. `GrantOverride` and `parseTrustedRoots` carry `OKFIT_TRUSTED_ROOTS` for CI, which the engine itself never reads. `HeldReason` names why code is held (`host`, `config-false`, `config-unset`, `not-project`, `outside-repository`, `grants-unreadable`, `repository-marker`, `owner`, `checkout`, `nested-repository`, `ungranted`, `grant-stale`), each with the command or edit that lifts it.

### `okfit new` and scaffolds

`planNew` and `runNew` (with `NewError`, `NewEnvelope` and `newEnvelope`) make one concept through its type's scaffold, written whole or not at all, inside the bundle, never over an existing entry or through a link. `okfit init` writes `project.md` through the `Project` scaffold of the resolved config.

### What `context` reports

`contextEnvelope` gains `profile_source` (origin, path, contract, code state, `held` and `grant`), `codes` (core's lint codes with owner `core`, beside the profile's), each type's `origin` and `scaffold`, each tag's `origin`, check status `profile-code-disallowed` and `checkout-untrusted` for a declared check whose code did not run, and `config_states` entries of tier `profile`. `describeProfile`, `profileLabel`, `isProfileProse` and `TrustEnvelope` are exported, and a profile's own words reach a front end as one plain line.

### Checks

The runner reruns a check whose check object changed, and a profile's findings fold like core's lint findings when a check fails on several documents. A profile check that names a file that is no place in the bundle fails as that check and reports nothing else. What a profile's check says is cleaned to one plain line.
