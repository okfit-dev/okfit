# @okfit/engine

## 0.41.0

### Features

- `okfit context` and the MCP tool `describe_vocabulary` say what each plugin is for. Each entry of `plugins` has a new `description`, the plugin's own, and `null` when it gives none or did not load.

### Bug Fixes

- A bare `[bundle] profile` that one of the project's plugins has is now reported once, by the finding that says how to write it (`"house/notes"` for `"notes"`). The `unknown profile` warning on stderr no longer appears beside it. [#868][#868]
- A mistake under `[plugins]` in a user-level or system config, such as a name with a space in it, no longer stops okfit in every project on the machine. Only a project's config declares plugins, so okfit does not read that table and reports it once as ignored (`config-misplaced-key`). Any other mistake in such a file still fails the run.
- A long error from a plugin keeps its start and its end and loses its middle. It lost its end before, where the cause often stands.
- A plugin with many problems has as many of them named in full as fit, and the rest counted (`and 14 more`). [#869][#869]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#868]: https://github.com/okfit-dev/okfit/pull/868

[#869]: https://github.com/okfit-dev/okfit/pull/869

## 0.40.0

### Features

- `okfit context --type <Type>` prints one concept type alone and in full: its guidance, required keys, fields with their allowed values, scaffold and body sections. Repeat the flag for more types. It works with `--bundle` and `--format json`, and refuses a type the config does not declare with the names of the ones it does. The whole context is too long for an agent that is about to write one concept.
- `@okfit/engine` exports `ContextTypesEnvelope` and `contextTypesEnvelope`, the JSON behind it. [#864][#864]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#864]: https://github.com/okfit-dev/okfit/pull/864

## 0.39.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.28.0 | 0.28.1 |
| @okfit/profiles | dependency | updated | 0.23.2 | 0.24.0 |

## 0.39.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.27.0 | 0.28.0 |
| @okfit/profiles | dependency | updated | 0.23.1 | 0.23.2 |

## 0.39.1

### Bug Fixes

- `MountPlumbing.mount` can add a submodule that follows a branch other than the remote's default. The add failed, because git fetched only the default branch. Such a submodule now gets the full history when it is added, and one on the default branch still gets one commit. [#850][#850]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#850]: https://github.com/okfit-dev/okfit/pull/850

## 0.39.0

### Breaking Changes

- `MountSpec.sparse` names the exact files and directories to check out. Before, it named directories, and the files at the root of the repository came along with them.
- `MountSkipReason` no longer has `ignored-files`, because a change of the selection no longer deletes ignored files.

### Features

- `CheckoutEntry` and `CheckoutDeclaration` have `sparse`, the files and directories to check out.
- A submodule is added with one commit of history, and `.gitmodules` records `shallow = true` for it. okfit fetches the rest only when it is needed to compare the checkout with the remote.
- Mounting a clean submodule moves it forward to a newer commit that the project records, for example after a pull. Local work is never moved.

### Bug Fixes

- A knowledge repository can keep its config in `.config/okfit.toml` or `.okfit.toml`. It needs a `[bundle_set]` and a `[contribute]` table there and no `[bundle]`. Before, only a root `okfit.toml` gave a mounted repository its bundles.
- `bundles = [...]` no longer hides the bundles of a repository that keeps them in a subfolder. It chooses bundles, and `sparse` chooses files.
- A submodule can be mounted in a second worktree of a project whose main checkout has it.
- `submitCheckouts` and `settleCheckouts` work in a submodule with one commit of history that is behind the followed branch. The submit was refused because of a commit that nobody had made.
- From a git hook of the project, okfit reads a mounted repository with its own config and index, and `sync --staged` stages there and not in the commit under way. [#848][#848]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.26.0 | 0.27.0 |
| @okfit/profiles | dependency | updated | 0.23.0 | 0.23.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#848]: https://github.com/okfit-dev/okfit/pull/848

## 0.38.0

### Breaking Changes

#### A `[styles]` table in a config is not read

- Writing rules come from plugins, and `[bundle] style` selects a style of one. A bundle whose config has `[styles]` gets a `config-unknown-key` finding.

- **Migration:** put your rules in a plugin whose style extends `okfit/plain`, declare it in `[plugins.<name>]`, and write `style = "<plugin>/<style>"`.

#### `ContextStyle` is a summary

- `style` in the context envelope has `name`, `description`, `limits`, `groups`, `rules` (a number), `lookup`, `origin` and `plugin`. `guidance` is gone, and `name` is the full name, such as `okfit/plain`.

- **Migration:** read the text of the rules from `styleEnvelope`.

#### Changed exports

- `Composition.styles` is a `StyleBook`, and `owners` has no `styles`.

- `mergeResolvedConfig` takes that book as its third argument.

- `ProfileDescription.style` is `ContextStyle | undefined`. It is `undefined` when the bundle selects no style or one that cannot be used.

- **Migration:** pass `composition.styles` of the bundle to `mergeResolvedConfig`, or `shippedComposition(builtins, profile).styles` where no bundle was resolved. Read the origin of a style from `style.origin` and its plugin from `style.plugin`.

### Features

- `styleEnvelope` answers what a bundle's style rules say about a name or a word. `okfit style` and the MCP tool `find_style_rules` both print it.
- A finding of a style rule has the level of that rule. A level in `[lint]` or in an override that differs from the style's holds for every finding of the code.
- `plugin-style-invalid` is reported on the config that declares the plugin, at the level that the bundle's own config gives. [#844][#844]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.25.0 | 0.26.0 |
| @okfit/profiles | dependency | updated | 0.22.0 | 0.23.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.37.0

### Features

- Export the derivation, trust and git history code that `@okfit/profiles` held: `Derivation`, `Trust`, `DriftReason`, `GitHistory`, `Canonical`, `BodyProvenance`, `RepositoryConfigRefusedError` and their types and errors. A program that provides `GitHistory` to the engine must take it from here, because the service's key is now `@okfit/engine/GitHistory`. [#842][#842]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/profiles | dependency | updated | 0.21.0 | 0.22.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#842]: https://github.com/okfit-dev/okfit/pull/842

## 0.36.0

### Breaking Changes

#### `PluginResolver` replaces `ProfileResolver`

- `ProfileResolver`, `loadProfile`, `ProfileRejected`, `profileLabel` and the types about where a profile came from are gone, with every export about grants (`ProfileGrants`, `GrantOverride`, `HeldReason`, `profileCodeTrust`, `trustEnvelope` and the rest) and `ProcessOwner`.

- **Migration:** give the plugins your program ships to `PluginResolver.layer({ builtins })`, for example `BUILTIN_PLUGINS` of `@okfit/profiles/builtin`. Read `composition` on a bundle's entry for its definitions, codes, checks and plugins. Delete code that looked up or wrote a grant.

#### Declared plugins run without a permission step

- Resolving a config runs the plugins it declares, except those of a config found in a directory above, outside any git repository, that nobody named. A program that must run none sets the `HostRestriction` reference, as the language server does for an untrusted workspace.

#### The context output has a new shape

- `profile_source` is gone from what `okfit context` and `describe_vocabulary` give. `profile_plugin`, `profile_description` and `plugins` replace it, and the `origin` of a type or a tag is `plugin` where it was `profile`.

### Features

- A project can declare several plugins, from files and npm packages, and use the types, tags, styles and checks of all of them together.
- A plugin whose changed text does not load keeps its last good version in a running process. A failed import is tried again at the next resolution.
- `configServicesLayer` and `PluginResolver.layer` take `onPluginCode`, called before the code of a plugin may run. `pluginErrorText` gives one clean line, with no absolute path, for what that code threw or rejected with.
- `installPlugins` downloads the declared packages into okfit's own cache and gives a `PluginInstallRow` for each, or fails with `UnknownPluginError`. Give it a config resolved under `withoutPluginCode`, which finds the plugins and runs none, and provide `CheckoutLockProcess` so that the lock of a killed install on the same host is taken at once. `PluginResolver` looks in that cache after `node_modules`: `configServicesLayer` sets it up, and `PluginResolver.layer` takes it as `cache`.
- `PluginOutcome.place` says where a package came from, and `PluginSources.elsewhere` is the second path to watch for one that is missing.
- `withoutTrailingSlashes` drops the slashes at the end of a path or a URL in linear time.

### Bug Fixes

- A checkout's lock records the host as well as the process id, through the new optional `host` of `CheckoutLockProcess`. A container and its host that share a checkout no longer take each other's fresh lock.

### Performance

- A path or URL in a config that ends in a very long run of slashes no longer holds the engine up. [#835][#835]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.24.0 | 0.25.0 |
| @okfit/profiles | dependency | updated | 0.20.0 | 0.21.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835

## 0.35.0

### Breaking Changes

- `loadPreviews` answers a `RowPreview` for each row, with the concept's own change under `own` and the cited files under `cited`.
- `changeSince` and `loadPreviews` need the `Digest` service.
- A checkout okfit submits from that has work left over is reported as `checkout-unsettled` (`warn`): a move that did not finish, a pull request that needs a person, or a record okfit cannot read. The message names the command to run next. [#828][#828]

### Features

- A verification records a digest of each code file the concept cites, under `x-okfit-integrity.verified.resources`. Line endings make no difference. A file in a private checkout is left out unless the bundle is private too.
- The check `cited-code` reports `resource-changed` when one of those files changed. It never counts as drift. A verification from before this release gets no finding until the concept is verified again.
- `citedSignals` gives each concept a `cited` state: `unchanged`, `changed`, `not-checked`, `not-recorded` or `none`.
- `citedReview` gives the patch of each cited file that changed since the verification, for a person to read before they verify again. `runVerify` and `runVerifyIds` take the digests that were shown (`shownCited`) and write nothing when a file changed after that.
- `changeSince` takes the `digest` of the verified version and finds its commit, also after a squash merge.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.53.0 | 0.53.1 |
| @effected/commands | dependency | updated | 0.31.0 | 0.31.1 |
| @effected/config-file | dependency | updated | 0.47.0 | 0.47.1 |
| @effected/facts | dependency | updated | 0.2.2 | 0.2.3 |
| @effected/files | dependency | updated | 0.18.0 | 0.18.1 |
| @effected/git | dependency | updated | 0.51.0 | 0.51.1 |
| @effected/github | dependency | updated | 0.47.0 | 0.47.1 |
| @effected/glob | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/jsonc | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/kit | dependency | updated | 0.26.0 | 0.26.1 |
| @effected/markdown | dependency | updated | 0.46.0 | 0.46.1 |
| @effected/markdown-lint | dependency | updated | 0.6.0 | 0.6.1 |
| @effected/package-json | dependency | updated | 0.38.0 | 0.38.1 |
| @effected/schemastore | dependency | updated | 0.39.0 | 0.39.1 |
| @effected/source | dependency | updated | 0.6.0 | 0.6.1 |
| @effected/store | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/toml | dependency | updated | 0.26.0 | 0.26.1 |
| @effected/walker | dependency | updated | 0.41.0 | 0.41.1 |
| @effected/xdg | dependency | updated | 0.40.0 | 0.40.1 |
| @effected/yaml | dependency | updated | 0.36.0 | 0.36.1 |
| @okfit/core | dependency | updated | 0.23.0 | 0.24.0 |
| @okfit/profiles | dependency | updated | 0.19.1 | 0.20.0 |

[#830][#830]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#828]: https://github.com/okfit-dev/okfit/pull/828

[#830]: https://github.com/okfit-dev/okfit/pull/830

## 0.34.0

### Features

- The context envelope lists the Markdown rules that report in a bundle, with their settings and overrides, as `markdown_rules`.
- A name in `[lint.markdown]` or `[markdown.rules]` that is no rule is now `config-unknown-key`. A rule written by its number is told the name to use: `MD013 is written "line_length"`.
- `stampConcepts` refreshes the `generated` stamp of named concepts through the plan and write of `okfit sync`. [#827][#827]
- A checkout of a code repository now gives the bundle that repository has at home, governed by that repository's own config (`.okfit.toml`, `okfit.toml` or `.config/okfit.toml`) and with the repository as its project root. `BundleEntry.repositoryBundle` marks it, its access is always `read`, and `BundleReadOnlyError.codeRepository` says why. `belongsToCodeRepository` tells it from the project's own bundle.
- `collectSet` takes `{ listed, reported }`. Findings of a mounted code repository's bundle are counted in the new `uncounted` of its `bundles` entry, and not in `diagnostics`, unless `listed` is `true`. One that cannot be read does not fail `runSet`, `loadSet` or `runSetGraph`: it is a finding, or listed in `unread`.
- Every bundle that is not mounted says why: `BundleEntry.absence`, `absenceOf`, and `reason` in the JSON envelopes. A checkout that gives no bundle has `noBundles` (`no_bundles` in JSON).
- `policyOf` refuses to submit or settle a checkout that holds only a code repository's own bundle. [#818][#818]
- `BundleEntry.unmanagedCheckout` (also on `PathPlacement`) marks a bundle that only checkouts of `kind = "path"` hold. `repositoryTrustFor` reads the git of such a bundle in the pin form, as it does the project's own. A staged `planSync` stays strict in every checkout. [#820][#820]

### Bug Fixes

- A mounted bundle's config that does not load is reported at the severity your `[lint] bundle_config_invalid` sets, not always as an error. When several folders of a workspace hold the file, the most severe of their settings counts.
- The `branch-exists` refusal of a submit names the branch and the git commands to look at it, keep it and delete it. [#827][#827]

### Performance

- The check for untracked cited files lists a repository's tracked paths once per run, not once per concept. Validating a bundle of 475 concepts in a repository of 11,700 files takes 2.8 s instead of 4.3 s. [#827][#827]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.22.0 | 0.23.0 |
| @okfit/profiles | dependency | updated | 0.19.0 | 0.19.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#818]: https://github.com/okfit-dev/okfit/pull/818

[#820]: https://github.com/okfit-dev/okfit/pull/820

[#827]: https://github.com/okfit-dev/okfit/pull/827

## 0.33.0

### Breaking Changes

- `access` of a mounted bundle whose own `okfit.toml` cannot be read or decoded (state `invalid`) is `read`, where it was what the project declared: the file may say so.
- `read_only_by` in `bundleRows` also names what is not a checkout: `[bundles.<name>]` when that table made the bundle read-only, and `okfit.toml` for the bundle's own config. A read-only bundle always has it.
- `ResolvedProjectConfig` says why profile code is held in one field, `codeHold`, with the `reason`, `because` and `remedy` of the hold that decided. It is `undefined` when nothing holds the code. The fields it replaces are gone:
  - `profileCode`, `profileCodeOff` and `profileCodeOffReason`: read `codeHold`. The code is switched off when its `reason` is `host`, `config-false`, `config-unset` or `not-project`.
  - `projectTier`: it was `false` exactly when `codeHold.reason` is `not-project`.
  - `configHeld`, `configHold` and `grantHold`: read `codeHold`.
  - `profileHeld` and `profileHeldReason`: read `codeHold` when its `covers` is `profile`.

  What is held, the reasons, the words and the remedies are the same.
- `source` in `JsonDiagnostic`, `CheckStatusEntry` and `ContextCode` is an open string, where it was a closed list, so its decoded type widens to `string`. A consumer must accept a value it does not know. `KNOWN_SOURCES` lists the values okfit writes today and what each one holds.
- `DiagnosticSource` has a new member, `markdown`, so an exhaustive match over it needs a case.
- The search for a project config stops at the root of the git repository that holds the start directory: the nearest directory with a `.git` directory or file. A config above the repository is no longer found by `buildConfigLayer` or `provideConfig`. Outside a repository the search still goes up to the filesystem root. Migrate a config shared by several repositories to `$XDG_CONFIG_HOME/okfit/config.toml`, or name it with `--config`. [#770][#770]
- The published declarations no longer offer the writers of the profile-code grants: `recordGrant`, `removeGrant`, `pruneGrants`, `removeAllGrants`, `planTrust` and `applyTrust`. They check nothing about who asks, and only the user grants profile code. Send the user to `okfit trust` and `okfit untrust` instead; `readGrants` and `profileGrantsLayer` still read the grants.
- Every other `@internal` member is out of the published declarations too, such as `ProfileResolverShape.resolveExternal`. Get a resolver from `ProfileResolver.layer`.
- `EngineChange` no longer has `BundlePinned` and `BundleUnpinned`. Dispatch `FolderAdded` and `FolderRemoved` with the project folder instead, or call `run` for one bundle whose config you hold in memory.
- `EngineEvent.references` is gone. The engine builds the reference contexts of a folder's bundles from their config; to pass your own, call `run` with `references`.
- The `BundleInputs` type is no longer exported. `RunOptions` takes the same inputs.
- `EngineBundle.entry` is a `BundleEntry`, not an `Option`: every bundle the engine knows comes from a folder. Read it directly.
- `site` on a `Failed` `FolderState` is a `FailureSite`, no longer an `Option` of one, and its `path` is an `Option<string>`. Every failed folder now has a site.

  **Migration:** read `state.site.path` and `state.site.range` where you read `Option.map(state.site, ...)`. Drop any code that looks for a `path` on `state.error`: `site.path` holds it for every error that names one.
- Each entry of `MigrationFixPlan.refused` is a `MigrationRefusal`, which has a required `cause`.
- `planMove` and `runMove` require `set`, the bundle set the moved concept's bundle belongs to.
- These refusals carry the exit code `64` instead of `3`: `InitOverwriteError`, `VerifyConceptNotFoundError`, `VerifyUnsupportedFrontmatterError`, `VerifyContentUnhashableError`, `VerifyStatusUnknownError`, `VerifyNotCurrentError`, `VerifyNothingToRevokeError`, `UnsupportedFrontmatterError`, and `PublicationNotFoundError` for a link. [#789][#789]
- `InFlightEntry` gains `attemptedCommit`: the commit settle last tried to push for the entry. A record written without it still reads.
- `PickerCandidate` and `DriftInspection` carry a required `source`: the text of the concept file as it was read, without a BOM.
- `PublicationEnvelope.digests[].body` is optional. It is absent for a source that is not mounted and was never stamped, and such a row has `state: "not-mounted"`.
- `VerifyBatchSkipReason` gains `changed-since-shown` and `content-unhashable`, `VerifyConceptNotFoundError` gains the reason `changed-since-shown`, and `PublicationNotFoundError` gains `reference-undeclared`, `reference-missing` and `reference-not-a-concept`.
- An update of a marked pull request is refused as `change-incomplete` when the checkout lacks a part of what the pull request changes. Nothing is pushed. The same update used to go out and take that part out of the pull request without a word.
- `InFlightFile` gains an optional `carried`, `InFlightEntry` an optional `replaced`, `SettleOutcome` gains `Restored`, `SubmitRefusalCode` gains `change-incomplete`, and `SettleDropRefusalCode` gains `restore-needs-foreground` and `restore-needs-one-checkout`.
- `entry`, the bundle a writer writes into, is required on `runSync`, `planSync`, `stampPublication`, `runVerify`, `runVerifyBatch`, `runVerifyIds`, `runRevoke`, `runRevokeIds`, `runMove` and `runNew`. Without it a writer used to skip the access check.
- `applyMigrationFixes` takes `ApplyMigrationFixesOptions`, which carries `entry`. `MigrationFixOptions` no longer does.

### Features

- A bundle whose own `okfit.toml` says `[bundle] access = "read"` is read-only wherever another project mounts it, and no `access` of that project raises it. The repository that holds the bundle is not held. The narrowest of the checkouts, the `[bundles.<name>]` table and the bundle's own config wins.
- `BundleEntry` has `ceiling` (`declared` or `unread`) and `readOnlyTable`, `BundleReadOnlyError` has `ceiling` and `table` and says so in its message, and `readOnlyNames` gives the `read_only_by` of an entry.
- `ceilingOver` says whether a directory about to be written lies in a mounted bundle its own config makes read-only, and which directory holds that config.
- `assertFilesWritable` refuses files that lie in such a bundle inside the one being written. Every writer runs it just before it writes, on the configs as they are then. `BundleEntry` and `BundleReadOnlyError` have `ceilingRoot` when the config is not at the bundle's own root.
- The context envelope's `bundles` carry `read_only_by`.
- `[bundle] access` in a file where it does nothing (a user-level config, the local file, a config whose bundle is at another path) is reported as `config-misplaced-key`.
- A run checks every Markdown file of a bundle for secrets with Betterleaks, in process, and reports each as `secret-detected` by its rule and place, never its value. The rules are the project's `.config/betterleaks.toml` or `betterleaks.toml`, else the built-in ones. `@betterleaks/sdk` is an optional peer dependency: install it to have the check, which has no macOS build yet.
- A mounted bundle is checked by the project's rules. When its checkout is `trusted`, its own Betterleaks config can add findings and never remove one.
- `Engine.secretsStatus`, `describeSecrets` and `secrets` on each bundle of the JSON report say whether a bundle was checked, and why not. A front end provides the scanner with `betterleaksLayer`. [#782][#782]
- The engine registers `cited-concept-missing` for the concepts of a bundle. While it is `off` it does not run. [#807][#807]
- `CodeHold` is the type of that field. Its `covers` says whether the hold reaches every bundle the config governs (`project`) or only the profile the config names itself (`profile`). `insteadOfOwner` marks a `grants-unreadable` hold where ownership holds the code as well. [#774][#774]
- `CheckStatusEntry` has an optional `reason`: one plain line that says why a check is `unavailable`. It is present for that status and for no other.
- `CheckStatusName` is the schema of the statuses a check can be listed with.
- `ReportSource` is the schema of the open `source` string.
- An error from a code family core owns counts in `lint_errors` and sets exit code `1`, as an error from core's own lint does. [#766][#766]
- `ContextType` carries `pending`, the required keys `okfit new` leaves for the author to add by hand. The list is empty when there are none.
- `ContextProfileSource` carries `code_owner_note`, which says that the owner of the working directory was taken to be the user. It is `null` when the user is known. `describeProfile` takes it as `codeOwnerNote`. [#811][#811]
- The engine runs core's `shape` check. An edit of one document reruns it for that document only; an edit of a shape reruns it for every document of the bundle. It runs whether or not profile code is allowed
- `okfit context` and the MCP tool `describe_vocabulary` list two more checks, `shape` and the planned `shape-words` [#766][#766]
- The engine supplies `Facts.ReferencedConcepts` to checks, from the bundles of the set that are loaded. It resolves and hashes nothing when no check that runs reads the fact. An edit in the other bundle that changes no referenced body reruns no check that reads it. [#811][#811]
- `bundleRows(set)` answers one row per declared bundle, present or not: the fields of `describeBundle`, whether it is the project's own, its purpose, its description and its concept count, which is `null` for a bundle that is absent or cannot be loaded. A caller that already holds loaded bundles passes them through `load`
- `FolderInput` takes an optional `order`, the folder's place among the workspace folders. A bundle root that several folders hold is validated with one folder's entry: the first that holds the code of its profile, else the first whose own bundle it is, else the first
- `decidingView(views)` is that rule, for a front end that shows the same bundle [#774][#774]
- `enclosingCheckout` also answers the checkout's `path`, its `access` for the project that declares it, every checkout that project mounts read-only (`readOnly`), whether the checkout has a config of its own (`ownConfig`), and the config files it read (`sources`). `contextEnvelope` takes it as `enclosing` and prints it as `enclosing_checkout`. [#771][#771]
- `FailureSite.phase` (`FailurePhase`) says which step of resolving the folder failed: `project-config`, `local-config` or `bundle-set`
- `site.path` is set for a file that could not be read and for a platform error, not only for a config that is missing or malformed
- `site.projectConfig` is the config file the folder had found when it failed, if any: the file to show a `bundle-set` failure on
- `describeFolderError(error, phase)` gives a folder's error as text, and leads a failed read with its phase [#768][#768]
- A severity applies per file: `[overrides.<id>.lint]` changes, raises or turns off a code for the files it selects. A code that is `off` in `[lint]` and set in an override is checked for those files.
- The engine runs core's `override-unmatched` check.
- A check whose severity differs by path is listed with the severity `mixed`.
- `applyFixes` applies the safe fixes of a bundle's findings, or plans them with `dryRun`, and `planFixes` is the planner under it. A file that cannot be written, or whose fixes keep changing each other, is refused with a reason and the others are written. A write that fails is a `FixWriteError`.
- `Engine.fixes` answers the findings of the last validation that carry a fix, and `Engine.fixesIn` those of a text you hold, for a file the bundle loads.
- A fix from a profile's check is cleaned as its message is, and dropped when it is ill formed.
- The JSON report has an optional `lint_fixes` key. [#785][#785]
- `EngineOptions.configReadLimit` bounds how long one event waits, in all, for the files its folders are resolved from. `EngineOutcome.stalled` names the folders that were not read by then: each keeps its state, or fails when it had none, and a read that ends late changes nothing. `EngineOutcome.overran` names those whose read ran over during this event, not an earlier one. At most three such reads are under way at once. Without the option an event waits as before.
- `EngineOptions.onLateReadEnd` is called when a read that outlasted the limit has ended, so the folders can be asked for again.
- `Engine.present` says which of a list of paths are on disk, within the same limit. [#790][#790]
- The engine registers `hard-wrapped-paragraph` for every Markdown file of a bundle, and `lintRepository`, `repositoryLinter` and `textLinter` run it on files outside the bundles too. While it is `off` nothing runs or is parsed for it. [#790][#790]
- A run reports `markdown/no-invisible-characters` for every Markdown file of a bundle. `[lint.markdown] default = "off"` switches it off with the rest of the family. [#781][#781]
- `makeSecretsReader` scans a text in hand by a bundle's rules and level, `maskSecrets` replaces what it finds with `SECRET_MASK`, and `stagedSecrets` finds the secrets a commit would take in. [#784][#784]
- okfit runs markdownlint's 53 rules over every Markdown file of a bundle: concepts, `index.md`, `log.md` and the rest. Every rule is off until you set one in `[lint.markdown]`, such as `line_length = "warn"`, or all of them with `default = "warn"`. A finding has the code `markdown/<rule>`.
- An edit reruns the rules for the edited file only, and a config edit reruns them only for the files whose rules it changes. [#778][#778]
- The engine supplies `Facts.Markdown` to a check that reads it. An edit of one file reruns its readers for that file only [#766][#766]
- `unknownFixCodes` says which of a list of codes and namespaces name no lint code.
- `importMarkdownlint` and `markdownlintToToml` turn a markdownlint or `markdownlint-cli2` options file into the `okfit.toml` tables that lint the same way. `MarkdownImportError` says why a file has none.
- A project's own markdown rules run beside the built-in ones. Their module goes through the same gate as profile code and is never imported while it is held. `BundleSet.ruleModules` and `BundleEntry.ruleModules` hold what became of each module, `describeChecks` lists it, and `planTrust` plans it.
- `mergeResolvedConfig` merges a project's config over the config a profile defines and okfit's defaults, as `resolveProjectConfig` does. Use it instead of calling `OkfitConfig.merge` twice, so what your program reports agrees with what `okfit validate` reports. [#774][#774]
- `MigrationRefusalCause` says as data why a migration fix was refused, such as `ReferencesRemain` with how many, or `FilesLinkOut` with which. `migrationRefusalText` words a refusal without the flags of the command line. `reason` is unchanged. [#806][#806]
- `runMove` rewrites the named references and relative links to the moved concept that other present, writable bundles hold. `MovePlan` gains `others`, `left` and `notMounted`.
- Each entry of `MovePlan.edits` carries `before`, the text it was computed from.
- `MoveEnvelope` gains the optional keys `rewritten` and `left`.
- `resolveBundleSet` reports `config-misplaced-key` on each user-level or system config whose `[profiles] allow_code = true` a config above it overrides. The setting still grants nothing there.
- `ResolvedProjectConfig.allowCodeIgnoredIn` lists those files, each file once and never the config that governs.
- `ResolveProjectConfigInput` takes `systemConfigDir`, so a test can point the system config tier at a directory of its own when it names a config explicitly, as `buildConfigLayer` already allows without one. It is for tests: a front end must not take it from a user. [#774][#774]
- The engine runs core's `path-hidden-character` check. Its findings are about the bundle and not about a file. [#790][#790]
- The engine supplies `Facts.MarkdownSettings` to a check that reads it. An edit of the settings or of an override reruns its readers only for the files where a setting changes
- A run over a bundle set reports `private-concept-named` when a `CLAUDE.md`, `AGENTS.md` or `README.md` outside every bundle names a concept of a private bundle: by a link, an `@path` import, a named reference or an id in a code span. The finding gives the file and the range, and never what was named. Resolved bundles and checkouts, and the context and bundles reports, carry `private` when it is true. [#785][#785]
- A profile's code module is read again after it is imported. When it no longer holds the text that was read before, or cannot be read, the profile's code is held with the new `HeldReason` `changed-while-loading`, none of its checks runs, and a `profile-unloadable` finding says that the file changed while it was loading and that code from it has already run.
- `HeldReason` has a new member, so an exhaustive match over it needs a case. [#790][#790]
- `repositoryFiles`, `lintRepository` and `fixRepository` list, judge and fix the Markdown files outside every bundle that the project's config names with `[markdown] files`. Without that key nothing is listed and git is not asked.
- `repositoryLinter` and `textLinter` judge a Markdown text by the project's or a bundle's markdown rules, with no disk or git.
- `[markdown] files` and `exclude` in a mounted bundle's config or a user-level one are ignored and reported as `config-misplaced-key`.
- The JSON report has an optional `outside`, and `lint_fixes` one too, when a run covered such files.
- `isRepositoryFileTooLarge` says whether a text is past the size `lintRepository` reads.
- `securityStatus` says what okfit checks in a project and what it does not, as a `SecurityStatus`: whether its bundles are checked for secrets and by which config, whether profile code may run and what decided it, whether `OKFIT_HOOKS` turns the agent plugin's hooks off, and whether there is a local config file and git tracks it. For each bundle it gives its access, its trust, whether a run would check it for secrets and why not, whether its own Betterleaks config runs, and which text of it reaches an agent unfiltered. It loads no bundle and scans nothing.
- `ContextEnvelope` has an optional `security`, and `contextEnvelope` takes it.
- `openSecrets` asks about several bundles with one set of scanners, and `PluginHooks` is where a front end says whether `OKFIT_HOOKS` turned the hooks off. [#790][#790]
- `loadEach(set)` loads every present bundle of a set on its own and returns each bundle or its load error, where `loadSet` fails whole
- `ContextType` carries `shape`, the sections a concept body of the type holds: `lead`, `extra_sections`, `order`, `sections` with every default filled in, and `notes` for the parts of the declaration that have no effect. It is `null` for a type with no shape. `ContextShape` and `ContextShapeSection` are the schemas. [#785][#785]
- `projectFolder` builds the `FolderInput` of a directory, with the root, config, local-overlay and order options a front end passes.
- `profileCodeTrust` builds the profile-code gate a front end provides (the process owner, the trusted roots and the user's grants) from the values it read of its process, with the note to show when an entry of the trusted roots is ignored.
- `configServicesLayer` provides every service config resolution needs, named by the type `ConfigServices`, so a library consumer provides one layer. With no gate it holds all profile code.
- `Engine.referenceContext` answers what a bundle's named references resolve against, open buffers before the disk, so a front end that follows a reference builds no context of its own.
- A comment in a file suppresses a lint finding there: `<!-- okfit-disable-next-line broken-links -- why -->`, `okfit-disable` up to `okfit-enable`, or `okfit-disable-file`. Name one or more codes, or a namespace such as `markdown/*`. Conformance errors cannot be suppressed.
- `suppression-unused` reports a code in such a comment that suppressed nothing, and `suppression-invalid` a comment with no code or with one that cannot be suppressed. Both default to `warn`, set by `suppression_unused` and `suppression_invalid` in `[lint]`. [#780][#780]
- `machineConfigPaths()` names the user and system config files okfit reads below a project's config, whether they exist or not
- Each profile in the `TrustEnvelope` has `pinned`: `false` for a profile outside the repository, whose digest no grant records
- `referenceValues` takes the concepts to read as an optional third argument. Without it, it reads the whole bundle as before
- A `BundleRow` of a present bundle that could not be loaded has `error`, the reason
- `runVerifyIds` and `runVerify` take `shown`, the file text a person was shown, and write nothing to a concept whose file differs from it. A change to `status` or `stale_after` alone counts.
- `stampPublication` takes `set` and stamps a source written `name:path` in another mounted bundle.
- The `references` check reports `reference-undeclared` for a Publication's `name:path` render source in a bundle that declares no references.
- `SettleOptions.restore` puts back into the working files what a marked pull request changes and they lack. It keeps every edit already there.
- `SubmitOptions.confirmRemoved` lets the listed changes leave the pull request. `Updated.removed` names every file it happened to.
- `enclosingCheckout` finds the declared checkout that a project root lies inside.
- The writing style a bundle selects with `[bundle] style` sets the levels of `style-sentence-length` and `style-avoid`: above the profile's `[lint]`, below the project's `[lint]` and the overrides. Each bundle is judged by the style of its own config.
- `shape-section-words` is reported.
- A concept's prose is built when a check first looks at it and kept until the document changes. A bundle that selects no style and sets no `min_words` builds none.
- The context envelope has `style` (`name`, `description`, `guidance`) when a style is selected. The type is `ContextStyle`. [#806][#806]
- `SettleDropRefusalCode` is exported: the two refusals `--drop` can get [#766][#766]
- A submit that updates a pull request applies its title to the new commit and to the pull request; `Updated.titleKept` says when GitHub did not confirm it
- `AlreadyOpen` and `NothingToSubmit` carry `dropTopic` when the submit's own entry still needs resolving and there is nothing to push
- `Updated.editsStay` says that no settle finishes the checkout's move, so the submitted edits stay working changes until the pull request is merged
- `AlreadyOpen.unrecorded` names commits the checkout holds that okfit did not record, on `okf/local` or another branch, and how to keep their change. It is also set when `HEAD` lost the recorded commit of the change and the checkout has, or may have, uncommitted changes
- A backup made while a conflict is resolved has its topic in its file name, and `backupTopic` reads it
- `SubmitSettled` lists `overwrittenGenerated`, the generated files a submit's settle step replaced

### Bug Fixes

- An `okfit.toml` that cannot be read at the root of a `[bundles.<name>]` table's bundle makes that bundle `invalid` and no longer fails `resolveBundleSet`.
- Two spellings of one directory on a case-insensitive disk are one bundle root. [#790][#790]
- A profile package that pnpm's global virtual store holds is refused with that cause and the setting that turns the store off, `virtualStoreType: project` in `pnpm-workspace.yaml`. The message used to say only that the package resolves outside the repository. [#806][#806]
- A `[lint.<namespace>]` table, or a key in one, that sets nothing is reported as `config-unknown-key`, in `[lint]` and in an override. It was silent. New warnings can appear in a project whose config did not change, and a project with `config_unknown_key = "error"` can start to fail.
- An unknown key in a config that has no bundle of its own is reported as `config-unknown-key`, on the file that holds it. Such a config was never checked. [#766][#766]
- A fix from a profile's check that would change `verified`, `generated` or a recorded digest is refused by `applyFixes` instead of written. [#806][#806]
- A move no longer crashes on a link that holds an image with the same destination, such as `[![a](x.md)](x.md)`.
- A move edits an image's own destination, also when its description holds the same link beside a bracket in raw HTML, an autolink or a title, or when the destination ends in a quote.
- `runMove` refuses with `changed-during-read`, and writes nothing, when a file changed since it was read. It used to overwrite the change.
- `runMove` looks at the destination again before the first write and just before the rename, and refuses or stops when it finds a file there.
- A write that fails part way through a move fails with `MoveWriteError`, which names the files already written and how to finish. [#766][#766]
- On a disk that ignores case, a bundle or checkout whose config path is spelled in another case than its directory now holds its files. A bundle with `access = "read"` could be written through the other spelling.
- `lint --fix` refuses a file that is deleted before its write and goes on with the rest, and writes several files at once.
- A write that fails names the first three files already written and how many there are, instead of all on one line. The error still carries every name. [#789][#789]
- `runSet` and the engine load the bundles to validate and the ones their declared references point into, not every present bundle, so an unrelated bundle that cannot be read no longer fails the run
- `runSet` reads each bundle once, where it read each one twice
- `runSetGraph` reports a cross-bundle edge once per source, target and kind
- `ConceptQuery.listInSet` accepts a type or tag that any of the bundles declares, also when no single bundle declares every requested name; over several bundles, `valid` on the error lists the names of all of them [#766][#766]
- `settleCheckouts` recognises its own push when the answer to it was lost and the branch could not be read for a while. The next run used to take the commit for someone else's and left the pull request to a person.
- `SubmitGitHub.headChecks` also counts the checks that only classic branch protection requires. It used to see those of rulesets alone, so settle kept waiting on a pull request whose required check had failed. [#789][#789]
- A failure in an engine step names the call that asked for the step, and no longer the span the engine was built in.
- Bundles of one set that name the same unknown profile are warned about once in a resolution, not once per bundle. [#807][#807]
- The file system of `OkfitPlatform` refuses to read a FIFO, a socket or a device, itself or through a link, with an error that names the file. Opening a FIFO nobody writes to used to block the process until `SIGKILL`.
- `runContext` with `withIndexText` reports an `index.md` that is a FIFO as present and unreadable. [#789][#789]
- `planNew` finds a name that differs only in a final sigma, or in a sharp s written as `ss`. macOS takes each pair for one file
- A withdraw or drop in `settleCheckouts` that is refused after its patch was saved finds that patch by its content on the next run. It no longer writes another copy each time, and is no longer refused for good after 99 [#807][#807]
- Every verify and revoke writer compares the file with the text it read, when it plans the edit and again before it writes. An edit or a deletion made in between used to be overwritten. [#766][#766]
- A checkout move that is stopped between its switch and the edits it puts back is finished by the next foreground settle or submit, which reports the files as `putBack`. The edits used to stay in a backup file only.
- An update that finds new conflicts with the followed branch and cannot move the checkout to show them gives the reason and what to do about it. It used to say only "submit again", which never helped.
- A checkout move that carries an edited symbolic link no longer reports it as `unapplied`, with a backup, when the link is back as it was.
- An update, a restore or a withdraw that needs a pushed commit git no longer has, and whose branch is gone too, fails as `pushed-commit-gone` and names the drop that goes on from there. It used to repeat git's own error. [#806][#806]
- `runMove` makes the destination's directories one at a time, each confined to the bundle, so a link swapped in while it runs gets at most one empty directory made through it. [#766][#766]
- A settle or submit that runs longer than 15 minutes keeps the checkout's lock, `okfit-settle.lock`, until it ends. Another run could take the lock over and work in the same checkout beside it [#814][#814]
- `okfit validate` no longer crashes with "Maximum call stack size exceeded" on a bundle with more than about 120,000 findings. [#781][#781]
- The limits on imported profile code count by the code module's real path instead of the manifest's, so two profiles that share a module share one count: 64 versions of a module, and 256 modules, in one process
- The refusal of a profile manifest that is not valid TOML gives the position as `InvalidValue at 1:13` instead of `InvalidValue at line 1, column 13`
- A profile package whose `package.json` is not valid JSON, or not valid UTF-8, is refused with that reason. A file that was not valid UTF-8 was read before, with the bad bytes replaced [#768][#768]
- A link in a checkout that passes through a link leaving a checkout nested inside it is refused. It was followed before when it ended inside the outer checkout [#784][#784]
- `submitCheckouts` no longer reuses the remote branch of a closed or merged pull request: the change goes to the next numbered branch, and nothing remote is deleted
- The next submit, or the next settle that works on a pull request in flight, removes the `okfit-submit/<topic>` branch and temporary worktree a killed run left, so the topic is no longer blocked with `branch-exists`. Both stay when a person committed there, or changed or added a file beside okfit's own commit, also once the followed branch holds that commit, and when okfit cannot tell whose an uncommitted file there is; `branch-exists` then says to remove the worktree first
- A leftover temporary worktree on no branch stays when it holds a changed or untracked file, or when its status cannot be read
- A settle push whose acknowledgement is lost is recognised as pushed when the remote answers again within a few seconds
- `SubmitGitHub.headChecks` no longer hides a defect as "no failed checks"
- The reason for an update okfit could not finish says that every invalid or untrusted entry and every commit left behind has to be dropped in the same run
- The `unsettled` refusal names the step that failed, without its raw message
- `settleCheckouts` finishes a checkout move that stopped between two record writes, instead of reporting it unfinished on every run
- A local commit a killed submit or update made and did not record is recorded by the next settle, so no later move loses it
- Conflict markers settle writes are always listed in the record, also when the run is killed right after, and an index such a run left unmerged is reset by the next one
- A listed link or a file past the read cap that holds no conflict no longer refuses every submit
- A foreground `settleCheckouts` names in `leftover`, also with nothing in flight, a backup whose move stopped or that an update kept, while the working tree does not show its edits
- A foreground `settleCheckouts` puts a recorded local commit back when neither `HEAD` nor `okf/local` holds it any more
- A submit no longer builds on a commit on `okf/local` that okfit did not record
- An in-flight entry is acted on only when its local commit is in the checkout's history or is one okfit made for it; otherwise it is reported and `--drop` is offered
- Dropping an entry works when its commit cannot be read: the patch comes from the pushed commit, and when that cannot be read either the outcome carries `unsaved`; `from` names the commit the patch was read from when nothing shows okfit made it
- A retired commit whose entry is gone no longer blocks a checkout for good: it leaves the record when the checkout does not hold it, and `drop` takes it out when it does
- A worktree or side branch left by a killed settle is removed before the next move; a commit of the user's on that branch refuses the move instead
- A listed conflict path that leads out of the checkout no longer refuses a submit when git does not track it and no entry waits for its resolution; `SubmitSettled.outside` names it [#766][#766]
- A change that adds a conflict example to a document is no longer refused as `unresolved-conflict` once its real conflict is resolved
- The `checkout-moved` refusal for a lost local commit names the settle that puts it back
- The `checkout-moved` refusal of an update whose local commit the followed branch already holds names the drop, `okfit bundles settle <checkout> --drop <topic>`
- The `checkout-moved` refusal of an update over commits okfit did not record, on `HEAD` or on an `okf/local` the checkout left, names them and a way out: a reset that makes them working edits when `HEAD` holds every recorded commit, else a return to `okf/local`, or a settle that puts the recorded commits back, and then `git cherry-pick -n` for each of the user's commits (an amended one included), so a change to the same lines as a later fix shows as a conflict; what the user removed from okfit's own commit is not brought back as a removal, so the refusal gives the `git diff` that shows it and says to take it out again by hand; when tracked files have uncommitted changes, it first asks for a commit of them, since that way back could undo a deletion without a word, and it does the same when `HEAD` only lost the recorded commit of that change, as after `git reset HEAD~1`; an earlier version okfit made is named apart, to be left out. When okfit has no local commit of the change, the refusal also says that the update replaces the pull request's change with what the files hold, and how to bring that change back; okfit does not check that it was. It no longer says to delete `okf/local` before they are saved
- A checkout move no longer removes a leftover temporary worktree that holds a person's commit or that a person switched to a branch of their own
- The `unresolved-conflict` refusal says what to do when the conflict is resolved and the marker lines left are an example
- A submit no longer says the checkout was left as it is when its move stopped after the switch: it names the settle that lists the backup
- An update that was pushed is `Updated` with `checkoutMoved` false, no longer `Failed`, when the followed branch cannot be read right after
- A submit and its settle step share one GitHub session [#766][#766]
- In a project that is a directory of its git repository, an untracked `README.md`, `CLAUDE.md` or `AGENTS.md` that names a private bundle's concept is now reported. The untracked files were looked up from the repository's root, so none of them was found below it. [#789][#789]

### Performance

- An edit of `[lint]` or `[overrides]` reruns a document check only for the files whose levels it changes. It used to rerun the check for every document. With a `kinds` override, a file that stops being a concept reruns itself only [#774][#774]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.2.1 | 4.2.2 |
| @effected/app | dependency | updated | 0.49.2 | 0.53.0 |
| @effected/config-file | dependency | updated | 0.43.2 | 0.47.0 |
| @effected/facts | dependency | updated | 0.2.1 | 0.2.2 |
| @effected/files | dependency | updated | 0.15.1 | 0.18.0 |
| @effected/git | dependency | updated | 0.49.4 | 0.51.0 |
| @effected/github | dependency | updated | 0.42.0 | 0.47.0 |
| @effected/glob | dependency | updated | 0.27.1 | 0.28.0 |
| @effected/jsonc | dependency | updated | 0.27.0 | 0.28.0 |
| @effected/kit | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/markdown | dependency | updated | 0.43.0 | 0.46.0 |
| @effected/schemastore | dependency | updated | 0.38.2 | 0.39.0 |
| @effected/source | dependency | updated | 0.5.1 | 0.6.0 |
| @effected/store | dependency | updated | 0.27.2 | 0.28.0 |
| @effected/toml | dependency | updated | 0.24.0 | 0.26.0 |
| @effected/walker | dependency | updated | 0.38.1 | 0.41.0 |
| @effected/xdg | dependency | updated | 0.36.2 | 0.40.0 |
| @effected/yaml | dependency | updated | 0.34.2 | 0.36.0 |
| @okfit/core | dependency | updated | 0.21.0 | 0.22.0 |
| @okfit/profiles | dependency | updated | 0.18.0 | 0.19.0 |
| effect | dependency | updated | 4.2.1 | 4.2.2 |
| @effected/commands | dependency | added | — | 0.31.0 |
| @effected/markdown-lint | dependency | added | — | 0.6.0 |
| @effected/package-json | dependency | added | — | 0.38.0 |

[#768][#768]

### Maintenance

- The repository moved to `okfit-dev/okfit`: the `repository`, `homepage` and `bugs` links in `package.json` now point at the new home [#761][#761]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#761]: https://github.com/okfit-dev/okfit/pull/761

[#766]: https://github.com/okfit-dev/okfit/pull/766

[#768]: https://github.com/okfit-dev/okfit/pull/768

[#770]: https://github.com/okfit-dev/okfit/pull/770

[#771]: https://github.com/okfit-dev/okfit/pull/771

[#774]: https://github.com/okfit-dev/okfit/pull/774

[#778]: https://github.com/okfit-dev/okfit/pull/778

[#780]: https://github.com/okfit-dev/okfit/pull/780

[#781]: https://github.com/okfit-dev/okfit/pull/781

[#782]: https://github.com/okfit-dev/okfit/pull/782

[#784]: https://github.com/okfit-dev/okfit/pull/784

[#785]: https://github.com/okfit-dev/okfit/pull/785

[#789]: https://github.com/okfit-dev/okfit/pull/789

[#790]: https://github.com/okfit-dev/okfit/pull/790

[#806]: https://github.com/okfit-dev/okfit/pull/806

[#807]: https://github.com/okfit-dev/okfit/pull/807

[#811]: https://github.com/okfit-dev/okfit/pull/811

[#814]: https://github.com/okfit-dev/okfit/pull/814

## 0.32.0

### Breaking Changes

#### The public surface is trimmed by 89 names

- `@okfit/engine` no longer exports 89 names that nothing else in the okfit packages imported. The barrel now holds what the CLI, the MCP server, the language server and the plugin use. If your code imports one of the names below, it stops compiling on upgrade.

- **Check and config plumbing:** `CheckLastRun`, `buildConfigLayer`, `DEFAULT_PROFILE_NAME`, `placeOwnBundle` and its type `OwnBundlePlacement`, `escapesBundle`, `escapesRoot`, the type `LinkClassification`

- **Declare and init helpers:** `DeclareCheckoutCode`, `RESERVED_CHECKOUT_NAMES`, `LOCAL_CONFIG_IGNORE_COMMENT`, `KNOWLEDGE_REPO_CONFIG`, `TargetFailure`

- **Reference, move and overlay internals:** `ExternalReferences`, `ReferenceCheck`, `ReferenceState`, `referencesOf`, `rewriteReference`, `readMarkdownSources`, `OverlayDocuments`, `layerOverlayFileSystem`, `makeOverlayFileSystem`, `withFallbackRange`, and the types `ExternalReferencesShape`, `Reference`, `ReferenceSource`, `UnlocatableReference`, `MarkdownSources`, `OverlayDocument`, `OverlayDocumentsShape`

- **Envelope parts and helpers:** `ContextBundleEnvelope`, `ContextCheckoutEnvelope`, `ContextField`, `ContextFieldValue`, `DistributionField`, `GraphCrossEdgeEnvelope`, `GraphEdgeEnvelope`, `GraphNodeEnvelope`, `GraphSummary`, `graphEnvelope`, `JsonSummary`, `SetDiagnosticsField`, `json`, `StaleSummary`, `staleSetEnvelope`, `SyncBundleEnvelope`, `SyncModeEnvelope`, `tally`, `diagnosticsOf`, and the types `Tally`, `BundlesCheckout`, `BundlesCheckoutGit`

- **Submit internals:** `ReplayConflict`, `branchFor`, `checkRules`, `classify`, `collectEdits`, `matchesNeedsApproval`, `policyOf`, `readRules`, `resolveSigning`, `resolveToken`, `verifyTree`, `withReplayTree`, and the types `CheckoutEdits`, `PullRequestStanding`, `PullRequestState`, `RulesCheck`, `RulesMismatch`, `RulesSummary`, `SettleStanding`, `Signing`, `SubmitPolicy`

- **Verify and graph internals:** `migrationFindings`, `refusedCheckoutFinding`, `runGraph`, `notCurrentAt`, `notCurrentDetail`, `resolveBatchTypes`, `selectAttestable`, `selectPickerCandidates`, `selectStaleCandidates`, and the types `GraphRunOptions`, `GraphRunResult`, `AttestableSelection`, `DriftInspection`, `RevokeResult`, `VerifyBatchResult`, `VerifyResult`

- **Migration:** none of these has a replacement under the same name, and they are not public API from here on. The set-level entry points `runSetGraph` and `graphSetEnvelope` stay exported. A result type you named (`VerifyResult`, `RevokeResult`, `VerifyBatchResult`) can be taken from the return type of the function that produces it. If you depend on another name in the list, open an issue so it can be exported on purpose.

#### `contextEnvelope` requires `checks` and `configStates`

- `contextEnvelope` used to treat a missing `checks` or `configStates` as an empty list. Both are now required inputs. Pass `describeChecks(...)` and `describeConfigStates(...)` for a bundle you describe, or `[]` for an envelope that describes no loadable bundle.

- **Migration:** add `checks: []` and `configStates: []` to a call that omitted them; the envelope is the same as before. [#687][#687]

#### Profile code never runs without a grant

- A library consumer of `@okfit/engine` that provides no `ProfileGrants` and no `ProcessOwner` runs no profile code from a path or a package: the defaults fail closed and the profile's code is held. Built-in profiles and profiles without a code module are not affected.

- **Migration:** a front end that wants such code to run provides `profileGrantsLayer` (or `profileGrantsFromFile`) and `ProcessOwner` (`processOwnerOf(process.getuid?.())`), and a `HostRestriction` when its host has its own notion of an untrusted workspace.

#### Lint codes and check ids are renamed

- `publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` are now `software-project/<code>`, and the check id `publications` is now `software-project/publications` (the `project-*` codes are raised by the new check `software-project/project`). There are no aliases. `okfit context` lists the checks under the new ids, and the `project-*` codes can now be configured in `[lint.software-project]`.

- A finding with a profile's code is reported with source `profile`, so the two `publication-*` findings move from `core.lint` to `profile` in a run's output, and an error among them counts in `profileErrors` of the summary, not `lintErrors`. A profile's warnings and info count with core's, in `lintWarnings` and `lintInfo`.

- An id in `EngineOptions.disabledChecks` that names an old check id is logged as a warning (`disabledChecks names no check`) and disables nothing.

- **Migration:** rename the codes and the check id in your own code, in `disabledChecks`, and in any config you generate.

#### Profiles are loaded profiles, and the services that resolve a config grew

- `BundleInputs.profile`, `ResolvedProjectConfig.profile` and `RunOptions.profile` are `Option<LoadedProfile>`, where they held a `Profile` from `@okfit/profiles`.

- `RunResult.profileDiagnostics` is a list of core `Diagnostic`s, where it was a list of `ProfileDiagnostic`s.

- `resolveProjectConfig` additionally needs `Digest`, `ProfileResolver`, `AppDirs`, `Xdg` and `Git` in its requirements, `resolveBundleSet` additionally needs `Digest` and `ProfileResolver`, and `EngineFolderServices` gains `ProfileResolver`. A caller provides `ProfileResolver.layer({ builtins })` with the list from `@okfit/profiles/builtin`, built once.

- `describeConfigStates` takes a third parameter, `BundleEntry.profileSources` is required, and `BundleEntry` gains `held` and `grant`.

- `ConfigRole` and the config source role gain `profile`, for the files a profile was loaded from.

- `CheckStatusEntry.status` gains `profile-code-disallowed` and `checkout-untrusted`.

- **Migration:** build the resolver layer once, provide the extra services where you resolve a config, and read a profile's findings from `profileDiagnostics`.

- Every file `@okfit/engine` reads or writes under a bundle is now confined to the bundle root, so a symbolic link cannot lead a read or a write outside it. A file okfit refuses because of a link is a skip with a reason, and is never written through the link. That adds members to several unions and changes one return type, so TypeScript code that matches on them can stop compiling.

#### New members of the skip and refusal reasons

- `SkipReason`, and the `skipped[].reason` of the `sync` JSON output, gain `"symlinked"`: the file is, or sits under, a link that stays inside the bundle (an alias of another file). A link that leaves the bundle or dangles stays `"symlink-escape"`.

- `VerifyBatchSkipReason`, and the `skipped[].reason` of `VerifyBatchEnvelope`, gain `"symlinked"` and `"symlink-escape"`, as sync's skips do: `symlinked` for a file that is, or sits under, a link that stays inside the bundle, `symlink-escape` for one that leaves it or cannot be resolved. A verify batch never lists a link out of the bundle (the loader drops it), so `symlink-escape` there means a link swapped in after the plan.

- `VerifyConceptNotFoundError.reason` gains `"symlinked"` and `"symlink-escape"` (exit 3). A single id, an id list or a revoke that names a link out of the bundle now gets `symlink-escape`, where it got `not-a-concept`; its message does not send the person to a file the link points to, because there is none inside the bundle.

- `PublicationNotFoundError.reason` gains `"symlinked"` and `"symlink-escape"`, and both exit 3 where every other reason of this error stays 64: a Publication that is refused because of a link is a file that exists, the same exit as verify gives for a link.

- `runRevokeIds`' `skipped` entries can carry `"symlinked"` or `"symlink-escape"`.

- `MoveError.reason` gains `"symlinked"` (a file the move would write is, or sits under, a link; refused at plan time, dry runs included), `"write-refused"` (a link appeared after the plan; nothing was moved) and `"aliased"` (a file in the bundle is a link to the file being moved, so the move would leave it pointing at nothing; refused at plan time, dry runs included, with the aliases listed one per line). `MoveError.list` is a new static helper that turns a list of paths into the one-item-per-line `detail` those reasons use.

- The error union of `stampPublication` gains `SyncPlanStaleError`: the Publication changed between the load and the write, nothing was written, and the edit stands.

- **Migration:** add the new members to an exhaustive `switch`, a `Record<SkipReason, ...>` or a `Match` on these types. Handle `"symlinked"` as a file that was not read or written because it is an alias of another file in the bundle: the person should sync, verify or move the file the link points to instead. Handle `"symlink-escape"` as a link out of the bundle: there is no file to name instead. Handle `"aliased"` as a refusal to move a file that other files link to. Match on the `PublicationNotFoundError` exit code through its `reason`, which now decides between 3 and 64. Handle `SyncPlanStaleError` from `stampPublication` by running the stamp again.

#### `runRevokeIds` returns `{ revoked, skipped }`

- `runRevokeIds` used to return an array of results. A link that appears after the plan used to abort the call after the first file had been written, without saying which. It now leaves that file alone, names it in `skipped`, and writes the rest.

```ts
// before
const results = yield* runRevokeIds(options);
// after
const { revoked, skipped } = yield* runRevokeIds(options);
```

- **Migration:** read `revoked` where you read the array. Report `skipped`, whose entries are `{ id, reason }` with `reason` `"symlinked"` or `"symlink-escape"`.

### Features

#### Failures that every document shares fold into one

- When a check fails the same way for every document (git unreachable, a held `index.lock`), the report used to carry the same finding once per document. The new `foldCheckFailures` takes the findings a front end is about to show and keeps the failure once, on the first document, with `(and N more documents)` appended. Findings that differ in text, check, bundle or severity each keep their own. A front end calls it after narrowing the report, so a run asked about one document still shows that document the failure.

```ts
import { foldCheckFailures } from "@okfit/engine";

const shown = foldCheckFailures(diagnostics);
```

#### `untracked` judges files behind named references

- A `name:path` resource that reaches a file in the project's own repository is now judged like any other cited path: `resource-ignored` and `resource-untracked` apply. A reference whose directory lies inside a declared checkout (a submodule or a path checkout) is skipped without asking git. `ReferenceRoot` gains an optional `own` flag that marks the first case.
- `ownNameFromDirectory(bundleRoot, path)` is exported. It returns the name the project's own bundle takes from its directory when `[bundle] name` is not set, so a front end can name that bundle the way the engine does.

#### Profiles by path or package

- A bundle's `[bundle.profile]` can name a profile with `path` (a directory holding `okfit-profile.toml`) or `package` (an npm package of the project). `loadProfile` is the one loader of every profile, built-in or not, and it refuses a profile whole with a plain line per problem (`ProfileRejected`). `ProfileResolver` resolves a name or a table, keeps the last good load of a profile that later fails to load, and reports each source (`ProfileSources`, `ProfileSourceNote`). A profile that resolves outside its repository is refused before it is read. Reads and imports are bounded: `MAX_MANIFEST_BYTES`, `MAX_MODULE_BYTES`, `PROFILE_IMPORT_TIMEOUT` and `PROFILE_IMPORT_LIMIT` (64 versions of one manifest's module per process, after which `profile-unloadable` says to restart).

#### Profile code trust

- Profile code runs only when the project's own config opts in and the checkout it comes from is trusted:

- `[profiles] allow_code` defaults to `false`, and `false` wins at every tier. A user-level or system config can only withhold, also under `--config`. A local overlay that git tracks, or that git cannot be asked about, grants nothing, and `--no-local` never lifts a refusal written there.

- `[checkouts.<name>] trusted = true` trusts the profile code of bundles in that checkout. A bundle in a nested repository no checkout declares is held.

- The project's config must lie inside the working repository, and the `.git` marker, the config file, the profile's manifest and its entry module must belong to the current user. A `.git` that is a link is no repository.

- Held profile code leaves the manifest in force, never imports the module, and reports one `profile-code-skipped` finding that says why and what to do.

#### Per-user grants

- A project's `allow_code = true` is not consent on its own: the user must also have granted the repository on this machine, in `<data dir>/profile-grants.json`. `planTrust` and `applyTrust` back `okfit trust`; `readGrants`, `recordGrant`, `removeGrant`, `removeAllGrants` and `pruneGrants` manage the file, which fails closed (a link, another owner, a group- or world-writable file or directory, a size over 256 KiB or malformed content grants nothing, and is never overwritten). A grant pins the digest of the manifest and entry module by default, so a later edit holds the code again as `grant-stale`; `track` follows edits. `GrantOverride` and `parseTrustedRoots` carry `OKFIT_TRUSTED_ROOTS` for CI, which the engine itself never reads. `HeldReason` names why code is held (`host`, `config-false`, `config-unset`, `not-project`, `outside-repository`, `grants-unreadable`, `repository-marker`, `owner`, `checkout`, `nested-repository`, `ungranted`, `grant-stale`), each with the command or edit that lifts it.

#### `okfit new` and scaffolds

- `planNew` and `runNew` (with `NewError`, `NewEnvelope` and `newEnvelope`) make one concept through its type's scaffold, written whole or not at all, inside the bundle, never over an existing entry or through a link. `okfit init` writes `project.md` through the `Project` scaffold of the resolved config.

#### What `context` reports

- `contextEnvelope` gains `profile_source` (origin, path, contract, code state, `held` and `grant`), `codes` (core's lint codes with owner `core`, beside the profile's), each type's `origin` and `scaffold`, each tag's `origin`, check status `profile-code-disallowed` and `checkout-untrusted` for a declared check whose code did not run, and `config_states` entries of tier `profile`. `describeProfile`, `profileLabel`, `isProfileProse` and `TrustEnvelope` are exported, and a profile's own words reach a front end as one plain line.

#### Checks

- The runner reruns a check whose check object changed, and a profile's findings fold like core's lint findings when a check fails on several documents. A profile check that names a file that is no place in the bundle fails as that check and reports nothing else. What a profile's check says is cleaned to one plain line. [#691][#691]

#### Writes never go through a link

- `sync` (concepts, index, log), `sync --publication`, `verify` and `verify --revoke`, and `mv` write through a confined, atomic write. A file that is, or sits under, a link is a skip with a reason (`symlinked` or `symlink-escape`), including a link that appears after the plan was made.
- `applySyncPlan` moves a refused write out of `written` into `skipped` under its reason. `--staged` no longer stages a file whose write was refused.
- In a verify batch or an id list, a file that became a link after the plan is a skip and the rest are written. It is not a failure that stops the run half way.
- `mv` reads the files it rewrites confined, refuses a source or a file with a link to it that is an alias, and checks the destination directory, and every directory above it, for a link before it creates any directory, then again after creating them and just before the rename. It refuses to move a file that an in-bundle link names (`aliased`). It also refuses a reserved name (`index.md`, `log.md`) in any letter case, as a destination file or as a directory of the destination.

#### `okfit context` can return the index text

- `ContextRunOptions.withIndexText` makes `runContext` read the bundle's root `index.md` once, confined to the bundle. `ContextResult` gains `indexText` (the first 2,000,000 bytes as UTF-8), `indexBytes` (the file's real size) and `indexUnreadable` (the index exists but could not be read). `ContextEnvelope` gains the optional `index_text`, `index_bytes` and `index_unreadable` keys, omitted when absent. An index that is a link out of the bundle is reported as absent, and one that cannot be read as unreadable, never as missing.

### Bug Fixes

- `Validate.run` ends its span exactly once, with the outcome of the step: a failed or refused bundle ends it as a failure, and an interruption can no longer leave it open. `okfit.diagnostics.count` now includes the `config-misplaced-key` findings a caller appends after the run (set `BundleInputs.entryIssues`).
- A failed `Validate.run` span exports only the error's tag. `describeFailure` and the other failure messages now scrub the repository and work tree paths, anything through a `.git` directory (including paths with spaces and Windows paths), and GitHub tokens wherever they sit. Git's own remedy text shows `<checkout>` where a path stood.
- An empty project root is warned about once, and the lints that judge a file against the project (`resources`, `surfaces`, `untracked`) report nothing for it. An unknown id in `disabledChecks` is logged. [#687][#687]
- The project's own bundle, when `[bundle] name` is not set, takes its directory's name without line breaks, control characters, bidi controls or TAG characters, and `okf` when nothing is left.
- A cleaned name equal to another bundle's fails as a duplicate. The error names the own bundle as taken from its directory and says to set `[bundle] name` to choose another. [#684][#684]
- `mergeLog` keeps what an author wrote in `log.md` that is not a dated day: the title and any text under it, and every `##` section whose heading is not a date, which stays as written right after the dated group above it. It used to drop those sections when sync rewrote the file.
- A write or a confined read that a link refuses says whether the link leads inside the bundle (`symlinked`) or out of it (`symlink-escape`) from the refusal itself, so a link loop on such a file is a `symlink-escape` skip rather than a failure, and a link swapped away again before the refusal is reported is no longer called `changed-during-read`.
- A link loop, and a dangling link whose text leads back to itself (`alias -> missing/../alias`), is a `symlink-escape` skip everywhere, `classifyLink` and the pre-checks that use it included: it used to fail the call with the `PlatformError` of the loop or a `NotFound`. `classifyLink` now reads the answer and the real location off one `checkConfined` call.
- A read that would otherwise take a whole very large `index.md` into memory stops at 2,000,000 bytes.
- The git revision that keys cached check results is now read whole from the repository the bundle sits in. Inside a git hook, an exported `GIT_DIR` could make `HEAD` come from another repository.
- Switching to another branch at the same commit now reruns the checks that read git [#684][#684]

### Performance

- After an edit, the check runner reruns only the checks whose inputs changed, instead of asking every check about every document. A typical edit in this repository's own bundle took roughly a quarter of the time in our measurement on one machine.
- `superseded-by-unresolved` reads only its own document's `superseded_by`, so a heading edit or an unrelated file no longer reruns it.
- A bundle that declares no reference no longer reruns `references` when another bundle is edited.
- `software-project/publication-drift` hashes no source while that code is `off`.
- A concept's trust signal is computed once and kept, so an edit recomputes the edited concept's signal only.
- Reference ranges, migration finding ranges and the fallback range given to a diagnostic without one are built from the document's line index instead of rescanning the file text per range. The ranges are identical. [#684][#684]

### Refactoring

- The engine's derived values are now held by `@effected/facts`, the kit's memoized derivation graph, in place of the engine's own copy. No report, exit code or exported name changes.
- When the engine hits an internal failure of a derived value, the defect's message now names the value: it read `FactFailure`, and it reads `the fact "<name>[<key>]" failed`.
- A check's failure line that quotes such a message shows the bundle's root as `<bundle>`, and the scrub every failure text goes through (`describeFailure`, the mount, settle and submit messages) turns a control character other than a line break or a tab into a space. [#690][#690]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.48.0 | 0.49.2 |
| @effected/config-file | dependency | updated | 0.42.0 | 0.43.2 |
| @effected/files | dependency | updated | 0.13.0 | 0.15.1 |
| @effected/git | dependency | updated | 0.48.0 | 0.49.4 |
| @effected/github | dependency | updated | 0.40.0 | 0.42.0 |
| @effected/glob | dependency | updated | 0.27.0 | 0.27.1 |
| @effected/kit | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/markdown | dependency | updated | 0.41.0 | 0.43.0 |
| @effected/schemastore | dependency | updated | 0.37.4 | 0.38.2 |
| @effected/store | dependency | updated | 0.27.1 | 0.27.2 |
| @effected/walker | dependency | updated | 0.38.0 | 0.38.1 |
| @effected/xdg | dependency | updated | 0.35.0 | 0.36.2 |
| @effected/yaml | dependency | updated | 0.34.1 | 0.34.2 |
| @okfit/core | dependency | updated | 0.20.0 | 0.21.0 |
| @okfit/profiles | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/facts | dependency | added | — | 0.2.1 |

[#684][#684]

### Other

#### What is not closed

- Okfit does not write through a link, with these windows left, all of them races against another process on the same machine:

- The kit's confined write checks the file just before the rename. A link that appears after that last check and before the rename is replaced, not followed, when it sits at the file itself. A parent directory moved out of the bundle and linked back in that window can still redirect the rename.

- On macOS and Windows, a directory above a file swapped for a link during a read can still redirect that read. Linux closes this by checking the open file's real path.

- The stale check of `sync` reads its targets without the confinement. A link swapped in after the plan whose destination holds different text fails with `SyncPlanStaleError` (exit 3) and nothing is written; one whose destination holds the same text is a skip.

- `mv` checks the destination's directories for a link before it makes any, and again after. A directory link swapped in between those two checks can still get empty directories created through it, outside the bundle; nothing is written through it.

- `mv`'s final rename acts on both the source and the destination path, and only the destination's directory is checked just before it: a parent of the source swapped for a link after the confined write of the moved file is the same class of race. [#689][#689]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#684]: https://github.com/spencerbeggs/okfit/pull/684

[#687]: https://github.com/spencerbeggs/okfit/pull/687

[#689]: https://github.com/spencerbeggs/okfit/pull/689

[#690]: https://github.com/spencerbeggs/okfit/pull/690

[#691]: https://github.com/spencerbeggs/okfit/pull/691

## 0.31.0

### Breaking Changes

- Every lint now runs as a check, and the coarse validate step is gone. `okfit validate`, `okfit lint`, the MCP server and the language server report the same findings in the same order as before, with one change noted below.

- `lintReferences` is removed. The lints are the engine's `resources`, `surfaces`, `untracked` and `references` checks.

- `EngineOptions.untracked` is replaced by `disabledChecks`, a set of check ids that are `unavailable` for the engine: not run and reporting nothing. The language server passes `untracked` and `config-local-tracked`. `untracked: false` becomes those two ids, and `untracked: true` becomes no option.

- `RunOptions.bundle`, `skipProvenance` and `skipUntracked` are removed, and so are the skip flags of `SetRunOptions`. `RunOptions` and `SetRunOptions` take `tier` (`full` by default; `edit` is what `--skip-provenance` asks for: no git command runs). `skipUntracked` becomes a `disabledChecks` set holding `untracked`.

- `untracked` no longer judges a file behind a named reference. `okfit validate` never judged one, because it passed no reference context, so no report changes.

- **Migration:** pass `tier: "edit"` where you passed `skipProvenance: true`, and `disabledChecks: new Set(["untracked"])` where you passed `skipUntracked: true`. A caller that loaded a bundle itself and passed it as `RunOptions.bundle` lets the engine read the bundle.

### Features

#### Check status

- `describeChecks` lists the checks a profile runs with each one's id, source, scope, codes, kind, severity, `requires` and status (`implemented`, `planned`, `unavailable`, `disabled-by-config` or `disabled-by-front-end`), and `describeConfigStates` lists each config file as `committed` or `rejected` with its reason. `ContextEnvelope` gains `checks` and `config_states`, which `contextEnvelope` takes as optional inputs. `Engine.checkStatus(root)` adds the age and reason of each check's last run. The types `CheckStatusEntry`, `CheckLastRun`, `ConfigSourceState` and `DescribeChecksInput` are exported, and so are `EngineServices` (what `run` and `runSet` need) and `BundleInputs.name`.

#### Edits reparse one file

- The engine now keeps each bundle's documents as sources and facts: one source per file's text and one for the walk. An edit reparses only the edited file, and the bundle is assembled from the parsed files instead of being loaded again.

#### Checks rerun by what they read

- A check runner reruns a check only when what it read changed. A memoized check runs again when the revision of a fact it read moved, or the severity of one of its codes. A reparse that gives an equal link graph does not rerun `broken-links`, and a config edit reruns only the checks that read the part of the config it touched. The clock is a fact: a keystroke does not rerun `stale` or `generated-at-future`, and the next full event does.

#### Git and disk state is served per revision

- A check that declares `requires: ["git"]` or `["disk"]` is given the engine's `GitFacts` or `DiskFacts`, kept per work-tree revision, so the checks that read git or the disk share one answer per event. The revision is read lazily, so an `edit` event (a keystroke) and a bundle no check asks git about spawn no git command. The revision stamps the git index file by its mtime, size and inode, which is a heuristic: an index change that keeps all three is not seen until a refresh request.

#### Refresh requests

- A check that requires git or disk never runs on an `edit` event and keeps its last result through it.
- `EngineEvent.refresh` runs every opaque check, and every check that requires git or disk, again for that one event, against fresh git and disk answers.

#### A failed check is one diagnostic

- A check whose run fails, by a typed failure or a defect, is stored as one diagnostic that names the check. It uses the first of the check's codes that is not `off`, at that code's configured severity, and the other checks still report. A diagnostic whose code the check did not declare is dropped and replaced by the same kind of failure.

#### Telemetry

- Each check run is a `Check.run` span carrying the check's id, scope and whether a refresh asked for it. It carries no project paths. The `Validate.run` span now ends after the bundle's checks have run, so it may end after `Engine.bundleStep`, and its `okfit.diagnostics.count` counts the diagnostics the bundle reports, check findings included.

### Bug Fixes

- A git failure in the provenance check no longer fails the bundle. It is reported as a `generated-at-drift` finding under that code's configured severity, in `okfit validate`, the language server and the MCP server. A refusal of the repository's git config is still a trust refusal that fails the call.
- Outside a git repository, tier-1 `generated-at-drift` findings are now reported. See the `@okfit/profiles` entry. [#659][#659]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.46.0 | 0.48.0 |
| @effected/config-file | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/git | dependency | updated | 0.46.0 | 0.48.0 |
| @effected/github | dependency | updated | 0.38.0 | 0.40.0 |
| @effected/glob | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.22.0 | 0.24.0 |
| @effected/markdown | dependency | updated | 0.39.0 | 0.41.0 |
| @effected/store | dependency | updated | 0.27.0 | 0.27.1 |
| @effected/walker | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/xdg | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/yaml | dependency | updated | 0.34.0 | 0.34.1 |
| @okfit/core | dependency | updated | 0.19.7 | 0.20.0 |
| @okfit/profiles | dependency | updated | 0.16.13 | 0.17.0 |

[#671][#671]

### Maintenance

- `YamlFrontmatter` is imported from `@effected/markdown/yaml`, where the codec moved in `@effected/markdown` 0.40
- Failure text for kit errors that carry command output now renders through the kit's `ErrorText.withOutput`. The text consumers see is unchanged. [#678][#678]
- Failure messages keep what git printed on `@effected/git` 0.47, which no longer puts git's stderr on an error's `message`. A mount, settle or submit failure, a project-root git error, the JSON error envelope and the CLI, MCP and LSP failure lines read the error's output where the kit now offers it, so they say what they said before, scrubbed as before. [#671][#671]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#659]: https://github.com/spencerbeggs/okfit/pull/659

[#671]: https://github.com/spencerbeggs/okfit/pull/671

[#678]: https://github.com/spencerbeggs/okfit/pull/678

## 0.30.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.45.0 | 0.46.0 |
| @effected/markdown | dependency | updated | 0.38.0 | 0.39.0 |
| @okfit/core | dependency | updated | 0.19.6 | 0.19.7 |
| @okfit/profiles | dependency | updated | 0.16.12 | 0.16.13 |

[#652][#652]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#652]: https://github.com/spencerbeggs/okfit/pull/652

## 0.30.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.45.0 | 0.46.0 |
| @effected/config-file | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/git | dependency | updated | 0.44.0 | 0.45.0 |
| @effected/glob | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/schemastore | dependency | updated | 0.37.3 | 0.37.4 |
| @effected/walker | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/xdg | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/core | dependency | updated | 0.19.5 | 0.19.6 |
| @okfit/profiles | dependency | updated | 0.16.11 | 0.16.12 |

[#645][#645]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#645]: https://github.com/spencerbeggs/okfit/pull/645

## 0.30.0

### Breaking Changes

#### `BundleSession` is removed

- `BundleSession` and the types that went with it are no longer exported: `BundleSessionOptions`, `BundleSessionServices`, `BundleSessionShape`, `RevalidateOptions`, `RevalidateResult` and `WatchedFilesOutcome`. `RevalidateError` and `RevalidateTier` stay.

- **Migration:** build an engine with `makeEngine` and send it events. A buffer that opens, changes or closes is a `DocumentOpened`, `DocumentChanged` or `DocumentClosed` change. A revalidation is a `dispatch` whose `validate` names the bundle roots to run, and the root's `Validated` outcome carries `changed` (the files whose diagnostics moved) and `current` (every file's diagnostics), as `RevalidateResult` did.

### Features

#### The engine is public

- `makeEngine` builds an in-memory engine that applies document, config and folder changes to a fact graph and answers queries from committed state. The `Engine`, `EngineOptions` and `EngineFolderServices` types and the event and state types come with it.
- `resolveFolderSet` adds a project folder to an engine and answers its resolved config and bundle set, failing with the folder's own error when it cannot resolve. `openDocuments` hands documents to the engine as open buffers, with the same path checks as `--document`. `runEntries` validates the present bundles of the folder in one event and answers the run `runSet` answers.
- A config file is accepted whole or rejected whole. A folder that has already resolved keeps its set when a config edit does not load, and the rejection is on the engine's record. A folder with no earlier good state fails.
- A `Failed` folder's `site` names the config file for a malformed config, a missing config path and, when a project config file was found, a set that cannot exist.
- The engine releases the sources of folders and bundle roots that nothing reaches any more.

#### Validation spans

- A bundle's `Validate.run` span is nested under `Engine.bundleStep` and `Engine.dispatch`. A buffer edit emits no span. Individual span names are not a contract and may change between releases.

#### Parser position in a malformed config message

- The message of `ConfigMalformedError` for a TOML syntax error now ends `toml parse failed: <Code> at <line>:<column>`, for example `toml parse failed: ExpectedTableHeaderClose at 1:8`. [#638][#638]

#### Telemetry helpers for front ends

- `telemetryRequested(env)` says whether an environment asks for OpenTelemetry export: `OTEL_SDK_DISABLED` is not `true` and at least one OTLP endpoint variable is not blank. A front end uses it to load an exporter only when one is wanted.
- `telemetryOffLine(cause)` builds the one stderr line a front end prints when its exporter cannot be built, for example `okfit: telemetry is off: OTEL_BSP_SCHEDULE_DELAY is not valid`. It names the variable, only when it is one of the `OTEL_*` variables Effect's exporter reads, and never its value. When no variable is at fault it says `okfit: telemetry is off: the exporter could not start`.
- `RunOptions.bundleName` names the bundle a validation run covers. The run's `Validate.run` span records it as `okfit.bundle.name`; without it the span carries the config's bundle name, or none.

#### Spans

- The engine now emits spans for a bundle validation (`Validate.run`, `Validate.runSet`) and for resolving the project config and the bundle set (`ProjectConfig.resolve`, `BundleSet.resolve`). Their attributes hold counts, ids and the bundle name.

### Refactoring

- Every span the engine names is now `Module.operation`. Spans that were `okfit/<area>/<name>` are renamed to match, for example `okfit/verify/runVerify` is now `Verify.runVerify` and `okfit/sync/syncGenerated` is now `Sync.syncGenerated`. Individual span names and attributes are not a contract and may change between releases. [#618][#618]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.44.0 | 0.45.0 |
| @effected/config-file | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/files | dependency | updated | 0.12.0 | 0.13.0 |
| @effected/git | dependency | updated | 0.43.0 | 0.44.0 |
| @effected/kit | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/schemastore | dependency | updated | 0.37.2 | 0.37.3 |
| @effected/source | dependency | updated | 0.5.0 | 0.5.1 |
| @effected/xdg | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/core | dependency | updated | 0.19.4 | 0.19.5 |
| @okfit/profiles | dependency | updated | 0.16.10 | 0.16.11 |

[#638][#638]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#618]: https://github.com/spencerbeggs/okfit/pull/618

[#638]: https://github.com/spencerbeggs/okfit/pull/638

## 0.29.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.2.0 | 4.2.1 |
| @effected/kit | dependency | updated | 0.20.0 | 0.21.0 |
| @okfit/core | dependency | updated | 0.19.3 | 0.19.4 |
| @okfit/profiles | dependency | updated | 0.16.10 | 0.16.10 |
| effect | dependency | updated | 4.2.0 | 4.2.1 |

[#616][#616]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#616]: https://github.com/spencerbeggs/okfit/pull/616

## 0.29.0

### Features

#### Plan verification over the bundle set

- `planVerifySet` plans a verify run per bundle. Each bundle is either `Ready`, carrying its identity and its candidates, or `Refused`, carrying a reason, a cleaned one-line message and the exit code that refusal ends with. `failureExitCode` maps a failure to that code, and `writerFailureReason` maps a failure of a bundle's writer to the reason its batch envelope carries (`unreadable` when the bundle could not be loaded, `failed` when its write failed). All are exported from `@okfit/engine`, along with the `VerifySetPlan`, `VerifyBundlePlan`, `VerifyRefusalReason` and `PlanVerifySetOptions` types.

- Each bundle's verifying identity is read from that bundle's own repository's git config (`okfit.actor`, else `user.name` and `user.email`), by a plain value read that the checkout trust rules do not gate. Only someone who can write that checkout's local git config can set it; cloned content cannot.

#### Several-bundle JSON shapes

- The verify batch envelope gained an optional `bundle` and an optional `refused { reason, message }`. `refusedBatchEnvelope` builds a refused envelope, and `VerifyEnvelopeRefusalReason` types its reason, derived from the envelope's own literals.
- A refused envelope carries no `verified_by` or `verified_at`, and the schema rejects one that carries both a refusal and verifier fields.
- The batch envelope's `exit_code` is now a number.
- `JsonFixes` items in `applied` and `refused` gained an optional `bundle`. `JsonFixes` also gained an optional `by_bundle`, one entry per bundle a `validate --fix` run covered. An entry may carry `failed { message, exit_code, written }` when that bundle's write failed, or `skipped: "read-only"` when the run left a read-only bundle alone. A run over one bundle has neither `by_bundle` nor `bundle` on its items.

### Bug Fixes

- A mount pin counts as "nothing committed" only when git reports an unknown ref. Any other git failure is now reported instead of being read as an empty pin.
- Conflict markers in a checkout are counted with git's own rule, the same one the settle stop hook uses.
- A refusal to write outside the bundle root is detected with the kit's confinement predicate rather than by matching the error's shape. [#608][#608]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.43.0 | 0.44.0 |
| @effected/config-file | dependency | updated | 0.38.0 | 0.39.0 |
| @effected/files | dependency | updated | 0.11.0 | 0.12.0 |
| @effected/git | dependency | updated | 0.42.0 | 0.43.0 |
| @effected/kit | dependency | updated | 0.19.0 | 0.20.0 |
| @effected/markdown | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/schemastore | dependency | updated | 0.37.1 | 0.37.2 |
| @effected/xdg | dependency | updated | 0.31.0 | 0.32.0 |
| @effected/yaml | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/core | dependency | updated | 0.19.2 | 0.19.3 |
| @okfit/profiles | dependency | updated | 0.16.9 | 0.16.10 |

[#608][#608]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#608]: https://github.com/spencerbeggs/okfit/pull/608

## 0.28.0

### Features

- `bundleForPath` chooses the bundle of a set that contains a document's path (matched by its root or its real root, or why none does), and `BundleSession.revalidate` takes the reference context to validate named references with
- The untrusted-text helpers (`plainLine`, `untrustedLine`, `withoutUnsafe`, `cappedLine`, `UNTRUSTED_LINE_CAP`) are exported for every front end, and `refusedCheckoutFinding` builds the one error finding a refused checkout gets, as `runSet` reports it [#588][#588]

### Bug Fixes

- A pull request whose head is a fork, or whose head repository was deleted, is refused instead of rebuilt
- A conflict file that is a link counts as unresolved, so settle does not call it resolved
- Settle refuses the move instead of losing a write made to a carried path before the switch: the checkout is switched with git's conditional checkout, which compares each carried path with what settle read, and a path it cannot hash refuses the move
- A mounted checkout whose own git config names a key okfit will not run git under no longer fails the whole set run. `runSet` reports every other bundle and gives the refused bundle one `bundle-config-invalid` finding that names it and the refused keys, so `okfit validate` exits 1 (it used to exit 3) and the MCP `validate_bundle` with `all: true` reports instead of failing. The finding is always an error: setting `bundle-config-invalid` to `warn` or `off` does not turn it down [#588][#588]

### Refactoring

- The checkout lock, the conflict-marker count, the lease push, the commit reads and the check of what a checkout move would overwrite now come from the kit's `@effected/files` and `@effected/git`
- Text from another repository is cleaned by the kit's `UntrustedText`: a joiner between pictographs is kept, a lone surrogate becomes U+FFFD, the blank fillers become a space, and `cappedLine`, `stripHidden` and `withoutUnsafe` are gone from the exports [#588][#588]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.42.0 | 0.43.0 |
| @effected/config-file | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/files | dependency | updated | 0.10.0 | 0.11.0 |
| @effected/git | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/github | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/kit | dependency | updated | 0.18.0 | 0.19.0 |
| @effected/schemastore | dependency | updated | 0.37.0 | 0.37.1 |
| @effected/walker | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/xdg | dependency | updated | 0.30.0 | 0.31.0 |
| @okfit/core | dependency | updated | 0.19.1 | 0.19.2 |
| @okfit/profiles | dependency | updated | 0.16.8 | 0.16.9 |
| @effected/commands | devDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/workspaces | devDependency | updated | ^0.51.0 | ^0.51.1 |

[#588][#588]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#588]: https://github.com/spencerbeggs/okfit/pull/588

## 0.27.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/config-file | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/files | dependency | updated | 0.9.0 | 0.10.0 |
| @effected/git | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/github | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/glob | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/jsonc | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/markdown | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/schemastore | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/store | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/toml | dependency | updated | 0.23.0 | 0.24.0 |
| @effected/walker | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/xdg | dependency | updated | 0.29.0 | 0.30.0 |
| @effected/yaml | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/core | dependency | updated | 0.19.0 | 0.19.1 |
| @okfit/profiles | dependency | updated | 0.16.7 | 0.16.8 |

[#586][#586]

### Maintenance

- `SubmitGitHub.layer` now provides Effect's `FetchHttpClient.layer` when it connects, because `@effected/github` 0.37 sends requests through Effect's `HttpClient`. Requests still go through the global `fetch`, and the public API and behavior are unchanged. [#586][#586]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#586]: https://github.com/spencerbeggs/okfit/pull/586

## 0.27.0

### Features

- `chooseBundle` and the `BundleChoice` type pick one bundle from a bundle set, and report why a selection cannot be answered
- `setEnvelope`, `describeBundle` and `setLevelFindings` build the bundle-set result envelope that `okfit validate` and `okfit stale` print. `describeBundle` and `collectSet` take the platform's `Path` service so a bundle's path is right on Windows too
- `staleSetReport` reports stale concepts across a bundle set, and takes the `Path` service as `path`
- `plainLine` and `stripHidden` reduce text to one visible line by removing control sequences and invisible characters [#584][#584]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#584]: https://github.com/spencerbeggs/okfit/pull/584

## 0.26.0

### Features

#### `settleCheckouts`

- New `settleCheckouts` follows the pull requests that `submit` opened for a mounted knowledge repository until each one lands. It takes `SettleOptions` (`names`, `mode`, `signInBackground`, and an optional `drop`) and answers one `SettleReport` per checkout, with one `SettleOutcome` per in-flight entry. `SettleMode` is `foreground` (does everything), `remote-only` (never changes the checkout's files, index, `HEAD` or branches) or `check` (reads only). `signInBackground(set)` reads the `[settle]` setting, and `REASONS` holds the fixed reason texts a front end may print.

- For each entry settle:

- lands a merged pull request: the checkout is rebuilt on the new followed branch and returns to it when nothing else is in flight

- withdraws a closed pull request and saves its change as a patch under the checkout's git directory

- rebuilds and force-pushes with a lease over okfit's own branch when only generated files conflict

- moves the checkout onto the new base, with conflict markers in the clashing files, for a real conflict, and marks the entry `needs-resolution`

- marks the entry `needs-resolution` for a failed required check, without moving the checkout

- asks for auto-merge again after a pull request is dequeued

- The work is bounded: 3 repairs, 3 auto-merge re-requests, and 10 repair attempts in a row that end without a push. A capped entry is reported and left for a person. A `drop` option forgets an entry by topic, or by `#<n>` position for an entry whose topic is not valid; its pull request is left open. An entry whose update's checkout move keeps failing can still be dropped, and the report names the step that failed.

- `settleNext(outcome)` answers what the agent does next, one of `submit`, `drop`, `settle` or `none`, and `REASON_NEXT` gives the word for each reason. `submit` is only for an entry settle marked `needs-resolution`, where a submit of the same topic updates the pull request.

#### `submit` follows settle

- `submit` takes a per-checkout lock and runs a foreground settle first. A second run on the same checkout is refused `busy`.
- `submit` no longer drops merged or closed entries silently. Its settle step lands merged pull requests and withdraws closed ones (a closed one's change leaves the checkout for a saved patch), and the outcome's new `settled` field says what it did.
- `submit` refuses while conflict markers that settle wrote remain (`unresolved-conflict`).
- Submitting the topic of an entry that settle marked `needs-resolution` updates that pull request instead of opening another. The new outcome is `Updated`. A submit under any other topic is held behind the marked entry.
- New refusal codes: `busy`, `unsettled`, `unresolved-conflict`, `foreign-commit`, `in-merge-queue` and `pull-request-not-open`.
- The in-flight record is now version 2. A version 1 record still reads, but a released okfit cannot read a version 2 record: do not run an older okfit against a checkout with pull requests in flight.
- `settle` is a reserved checkout name, like `add`, `mount`, `submit` and `update`.

### Bug Fixes

#### Security hardening

- This changes released behaviour of `submit` and of mount updates, not only the new command.

- Every git call near a checkout now ignores replace refs, grafts and the commit-graph file, so a planted replace ref or forged commit-graph cannot answer for a commit's parents.

- The followed branch is resolved by its full ref to an object id, not by a short name, so a planted tag named like the branch cannot stand in for it.

- A mount fast-forward uses the full ref (`refs/remotes/origin/<branch>`). [#572][#572]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/app | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/files | dependency | updated | 0.8.1 | 0.9.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/github | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/schemastore | dependency | updated | 0.35.1 | 0.36.0 |
| @effected/store | dependency | updated | 0.25.1 | 0.26.0 |
| @effected/toml | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/xdg | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/yaml | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/core | dependency | updated | 0.18.0 | 0.19.0 |
| @okfit/profiles | dependency | updated | 0.16.5 | 0.16.7 |
| effect | dependency | updated | 4.1.7 | 4.2.0 |

[#572][#572]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#572]: https://github.com/spencerbeggs/okfit/pull/572

## 0.25.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/app | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/files | dependency | updated | 0.8.1 | 0.9.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/github | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/schemastore | dependency | updated | 0.35.1 | 0.36.0 |
| @effected/store | dependency | updated | 0.25.1 | 0.26.0 |
| @effected/toml | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/xdg | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/yaml | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/core | dependency | updated | 0.18.0 | 0.18.1 |
| @okfit/profiles | dependency | updated | 0.16.5 | 0.16.6 |
| effect | dependency | updated | 4.1.7 | 4.2.0 |

### Maintenance

- Runs on Effect 4.2.0. File reads and writes keep their declared error types: a failed atomic write or read still surfaces as the same `PlatformError`-based errors as before.
- `bundles submit` names a consumer repository in its `Okfit-Consumer` trailer only when GitHub's answer gives both `visibility: "public"` and `private: false`. An older GitHub Enterprise answer with no `visibility` field now counts as not public.

## 0.25.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.17.1 | 0.18.0 |
| @okfit/profiles | dependency | updated | 0.16.4 | 0.16.5 |

## 0.25.0

### Features

- `okfit bundles submit` carries only files under the bundle roots okfit may write, and reports the rest as not carried
- A submit never overwrites a local file when it moves the checkout: it checks every written path and its parents against the filesystem, and leaves the checkout as it is when a move would destroy something
- The result names the paths involved: `notCarried`, `keptBy`, `alreadyOn` and `overwrittenGenerated`

### Bug Fixes

- The `Okfit-Consumer` trailer is written only when the consumer repository is public, so a private repository's name never lands in another repository's history

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/profiles | dependency | updated | 0.16.3 | 0.16.4 |

## 0.24.1

### Bug Fixes

- A relative `.gitmodules` URL is now resolved against the same base git uses: the current branch's remote, else the only remote when exactly one is configured, else `origin`. Before, a project whose single remote was not named `origin` compared a mounted submodule against the wrong address.

### Refactoring

- The project's operation in progress, its unstaged paths, a checkout's origin as written and the submodule URL base are read through `@effected/git` members, replacing okfit's own marker-file reading and relative URL resolver.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/config-file | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/files | dependency | updated | 0.7.0 | 0.8.0 |
| @effected/git | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/kit | dependency | updated | 0.15.0 | 0.16.0 |
| @effected/markdown | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/schemastore | dependency | updated | 0.35.0 | 0.35.1 |
| @effected/toml | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/xdg | dependency | updated | 0.27.0 | 0.28.0 |
| @okfit/core | dependency | updated | 0.17.0 | 0.17.1 |
| @okfit/profiles | dependency | updated | 0.16.2 | 0.16.3 |

## 0.24.0

### Features

- Part of [#443][#443]; delivers [#447][#447].

#### The mounts module

- `MountPlumbing` is the one service that runs git commands which change a checkout (clone, submodule add and update, fast-forward, cone sparse selection, staging a new pin, `.git/info/exclude`). It takes plain plumbing (`MountSpec`) and knows nothing of bundles or config. `inspectCheckouts`, `mountCheckouts` and `updateCheckouts` map a bundle set's declared checkouts onto it and return a `CheckoutReport` for each; `mountUrl` derives the fetch URL from `url` or `repo`.

- Only a checkout whose `kind` is `submodule` or `clone` is changed. A `path` checkout, or one with no `kind`, is inspected and never written to or fetched.

- `mount` never moves a submodule's pin. `update` fast-forwards and stages the new pin. Nothing commits, pushes, resets, cleans or discards work.

- A checkout okfit cannot vouch for is skipped, never failed: it is dirty, ahead, diverged, on another branch, detached, wired to another remote, mid-operation, unborn, without a followed branch, left with a module directory, a repository somebody cloned by hand at a registered submodule's path (`not-initialized`, also for one at a path the project does not register: okfit never adopts a repository), or its local git config holds a key outside an allow-list of what git writes for a checkout. A remote that refuses access is `unavailable` on the success channel.

- Everything run inside an existing checkout uses git's untrusted mode, and nothing descends into a mounted repository's own submodules.

#### Declaring a checkout

- `declareCheckout` is the edit behind `okfit bundles add`: it validates the declaration against the schema and the per-checkout rules over the set it would make, splices a `[checkouts.<name>]` table into the project config or the local file keeping every other byte, and writes atomically under one lock file per project. A project config that holds a `url` with a credential is refused. `BundlesEnvelope` and `bundlesEnvelope` render the result, `ContextCheckoutEnvelope` adds `checkouts` to the context envelope (omitted when none are declared), and `ensureConfigFileIgnored` makes a written local file git-ignored.
- Part of [#443][#443]; delivers [#452][#452], [#445][#445] and [#446][#446].

#### The bundle set

- `resolveBundleSet` turns a project's config into a `BundleSet`: every bundle it declares, discovers or takes from a checkout, each with a `BundleState` of `present`, `not-mounted` or `invalid`. A checkout whose root config cannot be parsed stays present and is reported as one `bundle-config-invalid` finding on the set's `issues`. A checkout is another repository's content, held by one rule: a symbolic link that physically lives inside a declared checkout may not lead outside that checkout, and a symbolic link that lives anywhere else belongs to the consumer and is followed. One resolver applies it to every checkout directory, bundle root (a checkout's listed or discovered bundle, a `[bundles.<n>]`, a `bundle_set` discovery and the own `[bundle]` alike), bundle or checkout `okfit.toml` and reference root, whoever named the path and however it is spelled. A bundle whose path goes through a link that leaves its checkout (or cannot be resolved) is `invalid` with one `bundle-config-invalid` finding naming the checkout and the link, and nothing under the link's target is stat'ed, read, listed, passed to git or written; the resolver only `lstat`s each prefix and resolves the link. A checkout whose own path goes through another checkout's link out has `CheckoutEntry.state` `invalid`, contributes no bundles and adds one finding to the set's `issues`. Every discovery walk, the consumer's own `bundle_set` included, refuses to cross such a link. A bundle's access is the narrowest of its entry's and that of every declared checkout whose real directory contains it, so a `read` checkout is never written through an alias, a nested checkout, a `[bundles.<n>]` or the own `[bundle]`. A checkout must be declared for its content to be held to it; the consumer's own links are followed, outside the project included. A root swapped for a link while a command runs is the same exposure a single bundle has always had. `placeOwnBundle` (with `OwnBundlePlacement`) places the `[bundle]` bundle alone, for a front end that serves only it, and `placePaths` (with `PathPlacement`) places any paths a writer is about to touch; `escapeText` is the finding's text, ending in what the refusal means for its caller. `SetDiagnosticsField` and `setDiagnostics` give the stale, graph, query list, sync and context envelopes an optional `diagnostics` key for the set's own findings. `ReferenceRoot.unreadable` marks a reference root a checkout makes unreadable, whose note says it cannot be read. A checkout whose real directory is the project root or contains it is a `BundleSetConfigError`. A filesystem failure on a path a checkout controls makes that bundle or checkout `invalid` with the finding rather than failing the set; in the consumer's own territory it still propagates. `BundleEntry.readOnlyBy` and `BundleReadOnlyError.checkouts` name the checkouts whose `access = "read"` made a bundle read-only, and `readOnlySource` picks what a refusal names. A name in a checkout's `bundles` that the checkout's `bundle_set` discovery did not find is `not-mounted`; direct naming applies only to a checkout with no `bundle_set`. The findings of the set itself take their severity from the consumer's own `[lint]`, whether or not it has a `[bundle]`. `selectBundles` narrows a set by name and fails with `UnknownBundleError` for a name that is not declared. `BundleSetConfigError` reports a set that cannot exist (two bundles with one name or one real directory, one bundle inside another whatever its access, or an unusable discovery glob). `describesOwnBundle` says whether a config has a bundle of its own; `BundleSet.own` holds that bundle's entry and `BundleSet.config` the consumer's effective config. `BundleSet.repo` asks git for the origin remote only when a bundle references a repository no present checkout holds. Types: `BundleEntry`, `BundleSet`, `BundleState`, `CheckoutEntry`, `OwnBundlePlacement`, `ReferenceRoot`.

#### The local config file

- `resolveProjectConfig` folds the git-ignored local file (`okfit.local.toml`, `.okfit.local.toml` or `.config/okfit.local.toml`, beside the config that won discovery) over the project config, and lists every loaded file as a `ConfigSourceInfo` with its tier. `localConfigPath` names the local sibling of a config file. `localTrackedFindings` produces the `config-local-tracked` finding. `ensureLocalConfigIgnored`, `LOCAL_CONFIG_IGNORE_PATTERNS` and `LOCAL_CONFIG_IGNORE_COMMENT` append the three names to a `.gitignore`. `BundleSession` reloads when a local file changes.

#### Access

- `writableOf` says whether a bundle can be written and `assertWritable` fails with the new `BundleReadOnlyError` (exit 64) before any file changes.

#### Running over a set

- `runSet` validates every selected bundle by its own config, profile and project root and resolves references between bundles. It loads every present bundle for the reference context, so `--bundle a` still resolves `b:` references. It needs `Git` and runs one `ls-files` unless provenance and untracked checks are skipped. Types: `BundleRun`, `SetRunOptions`, `SetRunResult`; `diagnosticsOf` flattens a result.
- `runSetGraph` builds each bundle's graph plus the edges that cross bundles (`SetGraph`, `SetGraphEdge`, `ConceptRef`, `SetGraphOptions`, `SetGraphResult`).
- `runContextSet` lists a set's bundles for `context` (`ContextBundle`, `ContextSetOptions`, `ContextSetResult`).
- `ConceptQuery` gains set-wide reads (`BundleConcept`, `SetConceptMember`, `SetConceptNeighbor`, `SetNeighbors`).
- `collectSet` gathers per-bundle diagnostics for rendering (`CollectedSet`).
- `RunOptions` takes an optional already-loaded `bundle`, so `run` does not load twice.

#### References between bundles

- `name:path` links and resources resolve against `[references]` and the set's checkouts. The resolver is exported as `resolveReference`, `referenceValues`, `referenceContextFor`, `loadSet` and `lintReferences` (with `LoadedSet`, `ReferenceContext`, `ReferenceResolution`, `ReferenceValue`). Body links classed `url` as well as `external` are read as references. A reference root counts as mounted only when its real path stays inside its checkout or the project root. A reference root whose `path` names no directory in a repository that is present here (a typo) is `reference-missing`, from `ReferenceRoot.missing`; a root that leaves its repository through a link (or through a link stored in a checkout that leaves it), and a repository that is not present, stay `reference-not-mounted`; for the first, `ReferenceRoot.escapes` is set and the note says the root's path is a link that leaves the repository. `classifyLink` reports whether a path is a link that stays inside a root, leaves it, or is not a link.

#### JSON envelopes

- New exports `graphSetEnvelope`, `staleSetEnvelope`, `GraphCrossEdgeEnvelope`, `SyncBundleEnvelope`, `ContextBundleEnvelope`, `JsonBundle` and `JsonConfigSource`. Envelopes gain optional `bundle`, `bundles` and `config_sources` keys, `cross_edges` on graph and `by_bundle` on sync. With one bundle in the run the output is what a single-bundle project always had. `SyncEnvelope.exit_code` is the code the process exits with (`0`, or `1`/`2` when the run met an `invalid` bundle), no longer the literal `0`. In a sync over several bundles the top-level `generated`, `index` and `log` hold the project's own bundle's results when it is in the run, and the "not selected" value when it is not.

### Bug Fixes

- `ContextEnvelope`'s `bundle_root` and `index_path` can now be `null`. This happens only for a config that declares a bundle set with no bundle of its own, where `index_exists` is `false`. A typed consumer must accept `null` for both.
- A file that is not valid UTF-8 (UTF-16 included) is refused by name, with the file left unchanged, by `verify`, `revoke`, the `sync` stamps and reserved-file reads, `mv` and the migration planner. Before, it could be read leniently.
- The migration planner gives three distinct refusal texts for a read it cannot do: a link that stays inside the bundle, a link that leaves it or dangles, and a file that changed under the read.
- A directory whose name starts with `..` is no longer read as a link out of the bundle.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.36.0 | 0.39.0 |
| @effected/config-file | dependency | updated | 0.31.1 | 0.34.0 |
| @effected/files | dependency | updated | 0.4.0 | 0.7.0 |
| @effected/git | dependency | updated | 0.34.0 | 0.36.0 |
| @effected/kit | dependency | updated | 0.14.0 | 0.15.0 |
| @effected/markdown | dependency | updated | 0.32.0 | 0.34.0 |
| @effected/schemastore | dependency | updated | 0.33.2 | 0.35.0 |
| @effected/toml | dependency | updated | 0.20.0 | 0.21.0 |
| @effected/walker | dependency | updated | 0.32.0 | 0.33.0 |
| @effected/xdg | dependency | updated | 0.24.0 | 0.27.0 |
| @okfit/core | dependency | updated | 0.16.0 | 0.17.0 |
| @okfit/profiles | dependency | updated | 0.16.1 | 0.16.2 |

[#443]: https://github.com/spencerbeggs/okfit/issues/443

[#445]: https://github.com/spencerbeggs/okfit/issues/445

[#446]: https://github.com/spencerbeggs/okfit/issues/446

[#447]: https://github.com/spencerbeggs/okfit/issues/447

[#452]: https://github.com/spencerbeggs/okfit/issues/452

## 0.23.0

### Breaking Changes

- `planMigrationFixes` and `applyMigrationFixes` no longer declare `YamlParseError` in their error channel; neither could fail with it. A caller that wrote `Effect.catchTag("YamlParseError", ...)` on either now fails to compile. Remove that handler: the only error left is `PlatformError`.

### Features

- `SkipReason` gains `index-unparseable` and `changed-during-read`; `VerifyBatchSkipReason` gains `changed-during-read`; `MoveError`, `QueryConceptNotFoundError`, `VerifyConceptNotFoundError` and `TargetFailure` gain the reason `changed-during-read`
- `okf-version-undeclared` now names a root index that is unclosed or unparseable, instead of reporting the version as merely missing (#512)
- `BundleSession` takes an optional `migrationTarget`. While the loaded bundle reads as older than that version (a declared `okf_version` of 0.2 or earlier, or none), each revalidate adds the OKF 0.3 migration findings to its diagnostics, and `planMigration` plans the safe fixes over the open editor buffers without writing anything (#489)
- New `markdown-links-out` migration finding, for a Markdown file that itself became a symbolic link out of the bundle after the load, so its references are unchecked
- New exported `MigrationWriteError`, which names the files already written when a migration write fails part-way; nothing is rolled back
- `MarkdownSources` gains `escaped`, the Markdown files that left the bundle through a link after the load; they are never read
- `VerifySelectionError` gains the public reasons `at-malformed` (an `--at` that is not a timestamp) and `status-needs-one-concept` (`--stable` or `--draft` with targets that resolve to more than one concept). A consumer that matches `reason` exhaustively must add both.
- `SyncResult.clockBehind` (`now`, `latest`, `concepts`) and the optional `clock_behind` key on `SyncEnvelope` report a run that saw a `generated.at`, or a changed concept's commit date, more than the tolerance ahead of the clock (#509)
- `ResolvedProjectConfig.configPath` carries the discovered config file's path; `RunOptions.configPath` and `BundleSessionOptions.configPath` now accept `undefined` (#506)

### Bug Fixes

- `okfit sync` keeps a file's CRLF or LF line endings when it rewrites `index.md` and `log.md` (#505)
- `okfit sync` never overwrites an `index.md` it could not read (#512)
- When a file changed during the load, sync holds back the indexes and log that would list it and the changed concept's own stamp; other concepts' stamps are still written, so a bundle that lost a file to a concurrent save is never written from
- `okfit mv` and `migrate --fix` refuse when a file changed during the load
- Containment checks now judge the whole path, not only its last segment (#460)
- The sync stale check compares each target with the text the bundle load read, so an edit that lands between the load and the plan is refused with `SyncPlanStaleError` instead of overwritten
- `okfit sync` refuses an `index.md` or `log.md` that was absent at the load and created before the plan: the index write fails `SyncPlanStaleError` at apply instead of overwriting it, and a log that appeared is skipped as `changed-during-read`, never as `log-unparseable`
- `PublicationNotFoundError` gains an optional `reason` of `changed-during-read`: `stampPublication` answers a Publication or render source that changed during the load with `"<path>" changed while it was read; try again` instead of "no concept"
- `makeOverlayFileSystem` answers the read-only `open` and `realPath` a confined read needs, so unsaved overlay documents read the same way as files on disk
- `ConceptQuery.get`, `ConceptQuery.neighbors`, `Targets.resolve` and `okfit verify <id>` answer a concept that changed during the load with `"<path>" changed while it was read; try again` (reason `changed-during-read`) instead of "no concept"
- A migration fix never writes through a symbolic link, even one that stays inside the bundle: the file whose real path is not its bundle path is refused (as data, naming the file it points to) at plan time and again before the write, so a rewrite can no longer change what its target's links mean. The alias's unfixed reference still holds the version fix
- `planMigration` loads its bundle afresh through the overlay, so a root-only link typed into another open buffer after the last revalidate holds the version fix; it no longer needs a revalidate first
- Migration fixes read and write only inside the bundle: a path that leaves it through a link is refused, and the check runs again immediately before each write
- Each migration write is confined to the bundle root (`AtomicFile.write` with `confineTo`): a link at the file or at a directory below the root is refused as data, checked again before the temp file opens and just before the rename. A link swapped in between that last check and the rename call itself can still redirect the rename
- A refused write withholds the `okf_version` edit, so a bundle is never left declaring 0.3 with a root-only link still unfixed
- A fix refuses a file that changed on disk after it was planned (every edit carries the text it was planned against), so a concurrent save is not overwritten. A link swapped in between the last check and the rename can still race (effected#1452)
- `okfit mv` refuses when a file links out of the bundle
- An open editor buffer, a `validate --document` text or an MCP `documents` text that starts with a BOM is read as the same file on disk would be, so it decodes as a concept (#532)
- The message of the `future` `VerifyNotCurrentError` now says the stamp is more than 5 minutes later than now and to run `okfit sync`, which re-stamps it to now (commit any edits to it first)
- `syncGenerated` now reports `generated-missing` before the uncommitted or untracked skip for a changed concept that has no generated block and no `actors.agent`, so the author is told the real blocker first (#515)
- `okfit sync` reports a held future stamp as `verified-after-now` on the run that holds it. A changed concept is still written, so it may now appear in both `written` and `skipped` (#509)
- A changed concept whose future stamp guards no verification dated after now is re-stamped to now on its first sync, so "commit, then run okfit sync" converges in one run (#509)
- `FrontmatterEdits.rendersDigests` writes the digest as the value of a bare `body:` or a `body: !!null` in a `renders` entry, instead of adding a second `body:` line (or, for a tagged null, a digest in front of `type:`) (#467)

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.5 | 4.1.7 |
| @effected/app | dependency | updated | 0.34.0 | 0.36.0 |
| @effected/config-file | dependency | updated | 0.29.0 | 0.31.1 |
| @effected/files | dependency | updated | 0.3.0 | 0.4.0 |
| @effected/markdown | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/schemastore | dependency | updated | 0.33.1 | 0.33.2 |
| @effected/store | dependency | updated | 0.25.0 | 0.25.1 |
| @effected/walker | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/xdg | dependency | updated | 0.22.0 | 0.24.0 |
| @effected/yaml | dependency | updated | 0.30.0 | 0.31.0 |
| @okfit/core | dependency | updated | 0.15.0 | 0.16.0 |
| @okfit/profiles | dependency | updated | 0.16.0 | 0.16.1 |
| effect | dependency | updated | 4.1.5 | 4.1.7 |

## 0.22.0

### Breaking Changes

- `VerifyNotCurrentError` no longer has the optional `batch` field. A batch, an id list and the pickers now skip a concept that cannot be verified, so a concept that is not current no longer stops a whole selection. The error gains an optional `kind` (`"blocked"`, `"future"` or `"near-future"`) and, for `"blocked"`, an optional `blockedBy` (the verification that stops sync re-stamping the concept), and its message is reworded. Drop any read of `batch`; read `kind` to tell how far ahead the `generated.at` is.

- `loadPickerCandidates` and `loadStaleCandidates` now return `leftOut` as `ReadonlyArray<VerifySkip>`, sorted by id, instead of a sorted `ReadonlyArray<string>` of ids. Read `leftOut.map((entry) => entry.id)` to get the ids.

- `RunOptions.projectRoot` and `BundleSessionOptions.projectRoot` are now required.

- The JSON, graph and stale envelopes' `okf_version` is `string | null` and reports the bundle's own declaration.

- Verifying a concept whose status is outside the vocabulary fails with `VerifyStatusUnknownError` unless the same write sets the status. Batch verify skips such a concept with reason `unknown-status`. `VerifyResult.status.from` is the raw status text.

- The version-mismatch warning is removed.

- `ScaffoldOptions.okfVersion` is now required: `init`'s scaffold writes that version into the root index instead of the spec constant, so a caller building `ScaffoldOptions` must pass it.

- `StaleEnvelope` gains a required `malformed` array and `summary.malformed`, and the input of `staleEnvelope` requires `malformed`. `ConceptSummary` gains required `raw_status` and `staleness`, and `QueryGetEnvelope`'s concept gains a required `replacement` (`string | null`). Decoding an envelope written by an older engine with these schemas now fails.

- The output unions widened: `SkipReason` gains `symlink-escape`; `VerifyBatchSkipReason` and `VerifyBatchEnvelope.skipped[].reason` gain `unknown-status`. An exhaustive `switch` over either must handle the new literal.

- `VerifyEnvelope.status.from` is widened from `Status | null` to `string | null`, because the status being replaced may be outside the vocabulary.

- New `VerifyNotCurrentError` (exit code 3). `verify` now refuses to write a verification dated before the concept's `generated.at`, since OKF 0.3 §5.3 would not count it. This applies on every write path, including `stale --verify`, whether the early time came from `--at` or from a clock behind a future `generated.at`. A batch fails whole. Callers that handle verify failures exhaustively must handle the new error; the fix is to verify at or after `generated.at`.

- "Already verified" now requires a current binding, so batch verify and the interactive picker no longer skip a concept that was verified before its last change; it is selected again.

- The drift reason in verify, query and stale envelopes may now be `verified-before-change`. An exhaustive `switch` over drift reasons must handle it.

- okfit's frontmatter keys now carry the `x-okfit-` prefix, and the engine moves old bundles forward.

- `sync` renames the old keys in place: the `integrity` block becomes `x-okfit-integrity`, and each built-in profile field becomes its prefixed key, but only where the merged config declares the prefixed field for that concept's type, not the bare one, and the type's `required` list does not name the bare one. Quote style, values, comments and order are kept, the ids are reported as `migrated`, and a second run changes nothing.

- A concept that sync cannot stamp (uncommitted edits, untracked, no `generated` block) is still renamed, so an id can appear in both `migrated` and `skipped`.

- `SkipReason` gains `legacy-key-conflict` (a concept has both spellings of a key; nothing is written) and `legacy-key-unsupported` (the key cannot be renamed in place: a flow-style document, an alias or a `<<` merge in the old integrity block, a duplicated key or an explicit `?` key). An exhaustive `switch` over skip reasons must handle both.

- `VerifyUnsupportedFrontmatterError.key` is now `"x-okfit-integrity"` rather than `"integrity"`, and its `shape` gains `legacy-key`, raised when verify meets a concept that still carries the old block.

- `FrontmatterEdits.rendersDigests` takes the key spelling to edit, defaulting to `x-okfit-renders`.

- The migration fix refuses a concept that still uses the old keys and says to run `okfit sync` first; the other fixes still apply.

- Run `okfit sync` once per bundle. The content digest now excludes `x-okfit-integrity`, so renaming `integrity` loses no verification; renaming a profile key changes the digest, so a verified concept with a profile field needs `okfit verify` again.

### Features

- `okfit sync` keeps a root `index.md`'s existing frontmatter and only writes `okf_version` when the block declares none.
- `ConceptSummary.status` may be `unknown` for a concept whose status is outside the known vocabulary.
- `okfit sync` re-stamps a `generated.at` more than 5 minutes later than now, and caps a changed concept's new stamp at now. It never lowers a stamp when that would make a verification count: the re-stamp is skipped with the reason `verified-after-now`, the cap is not applied, and a changed concept's stamp is never moved back below the stamp it replaces when a verification falls between the two. `SyncSkip` is exported, and `SkipReason` gains `verified-after-now`.
- Verify skips a concept that cannot be verified at the verification time, with the skip reason `not-current`, in a batch or an id list. The picker loaders leave such rows out and return the ids as `leftOut`.
- `VerifyBatchSkipReason` gains `not-current`, and `notCurrentAt` is a new export. `VerifyOptions`, `VerifyBatchOptions` and `VerifyIdsOptions` take an optional `now`.
- `RunOptions.configPath` and `RunResult.legacyKeys` are new. `RevalidateResult.current` and the type `DiagnosticsByFile` are exported.
- `validate --target 0.3` and its `--fix` cover root-relative links in every Markdown file of the bundle (index files, `log.md`, typeless and frontmatter-less files), not only concepts.
- `--fix` holds the version change back, with one refusal per cause, while a reference still resolves only from the bundle root, while an Attested Computation would lose its computation, or while a Markdown file cannot be read.
- A malformed config error names the failing key and the reason, for example `malformed config <path>: lint.missing_index: Expected ...`.
- New export `readMarkdownSources` and its `MarkdownSources` type. `migrationFindings` takes an optional list of extra sources to scan for root-relative links.
- New exports `futureAtRefusal`, `notCurrentDetail`, `NotCurrentDetail` and `VerifySkip`.
- `loadPickerCandidates` accepts `now`, the instant a left-out row's not-current kind is judged against. It defaults to the clock.
- The `skipped` entries of a batch, an id list and `selectAttestable` are `VerifySkip`. A `not-current` skip carries `notCurrent`, and an `unknown-status` skip carries the raw `status`.
- `VerifySelectionError` gains the reason `at-future`. `runVerify`, `runVerifyBatch` and `runVerifyIds` refuse with it when given `now` and an `at` more than 5 minutes later than it.
- `runVerifyIds` skips a concept with an unknown status, with the reason `unknown-status`, and verifies the rest. It used to fail the whole call.
- Repository resources are checked only inside the project root. A value outside it is reported as `resource-outside-project` and is never read, stat'ed or passed to git.
- `ConceptSummary` gains `raw_status` and `staleness`; `ConceptFilter` gains `current` and accepts the `unknown` status; `ConceptQuery.get` gains `replacement`; `rawStatusOf` is exported.
- The stale envelope gains `malformed` and `summary.malformed`, listing unreadable `stale_after` values.
- `mv` rewrites `computation`, `executor.resource`, `attester.resource`, `superseded_by` and a single-mapping `sources`. It now runs on a bundle that holds non-concept `.md` files and rewrites their links (`ReferenceSource` is exported).
- `init` writes `title` and `description` into a new root index.
- `escapesBundle` and `escapesRoot` are exported: whether a reserved `index.md` or `log.md` is a symlink out of the bundle (a dangling link counts), the one check `sync`, `context` and the MCP server share.

#### Migration findings and safe fixes

- `migrationFindings(bundle, config, target)` reports what in a bundle reads differently under a target OKF version. Each `MigrationFinding` carries one of five `MigrationCode`s: `okf-version-undeclared`, `okf-version-older`, `okf-version-unparsable`, `root-relative-path` and `computation-locator`. A `computation-locator` finding is reported only when the Computation section reads differently under the target: a depth-one section that is exactly one fenced block reads the same and is not reported. A finding that has a safe fix names its `MigrationFixKind` (`okf-version` or `root-relative-path`).
- `planMigrationFixes` and `applyMigrationFixes` (options `MigrationFixOptions`, result `MigrationFixPlan`) carry out the two safe fixes: declaring `okf_version`, and rooting a bare reference that resolves only from the bundle root. Every edit is planned before any file is written, so a failure while planning writes nothing. `refused` lists a fix that was not planned, with the reason, and the other fixes still apply: the version fix is refused while a root-only reference remains, and when the root index frontmatter does not parse (malformed YAML or a duplicate key), in which case no `YamlParseError` escapes and the file is left as it was. `drifts` lists each edited concept whose okfit verification integrity was current before the edit, and each edited concept whose recorded body digest could not be re-recorded. A fix that repairs a link re-records the concept's generated body digest, so `generated.at` is kept. A fix never writes a verification.

#### `run` and the JSON report

- `run` accepts `target` and returns `migration`, the findings for that target (an empty list without one).
- Diagnostics have a fourth source, `"migrate"`. A migrate diagnostic never affects the exit code.
- The JSON envelope gains optional `target` and `fixes` (type `JsonFixes`: `applied`, `refused`, `drifts`, `dry_run`), and a diagnostic may carry `fix`.
- `summary.migration_findings` is a new field in JSON output. It is always present, and is `0` when no target was given. Code that validates the envelope against a closed shape must allow it.
- `sync` now stamps `generated.at` as the earlier of the derived instant and a human verification binding that covers exactly the current content. Content that was verified and then committed keeps its verification current instead of being outdated by the commit time. The clamp never moves `generated.at` backwards: when the binding is earlier than the concept's existing `generated.at` (a revert to previously verified content, or a hand-written binding), `sync` stamps the derived instant, and a concept with no `generated.at` is still clamped.

### Bug Fixes

- Resource findings are ranged correctly after an ignored `sources` entry.
- The 0.3 migration no longer reports an empty Computation section, and its refusal names the hand edit.
- A malformed config reports every invalid key, not only the first.
- Sync keeps a byte-order mark on `index.md` and `log.md`.
- `computation-locator` no longer requires `runtime`, and judges a CRLF Computation section the same as its LF twin.
- The move planner keeps a UTF-8 byte-order mark on the files it rewrites.
- When a move repairs links in a concept whose recorded body digest matched before, the digest is re-recorded, so the next sync keeps `generated.at`. A stale or missing digest, and a concept still on old key names, are not re-recorded.
- If a matching digest cannot be re-recorded because of the integrity block's layout, the concept is listed in `drifts`, even if no human verified it.
- For a root `index.md` whose frontmatter is never closed, `okf-version-undeclared` now carries a `fix`, and the migration refuses that fix with the reason.
- `sync` skips an `index.md` or `log.md` that is a symlink out of the bundle (skip reason `symlink-escape`).
- `sync` never stamps a version into a root index that declares none, unless the config names one.
- `context` reports `index_exists: false` for a root `index.md` that is a symlink out of the bundle or dangling, and never reads its target (it may resolve the link's real path to decide containment). The session-start hook therefore no longer prints such a file.
- A Surface `resource` glob with a leading `/` resolves from the bundle root, not from the Surface's directory.
- `init` no longer writes root `title` and `description` into a bundle that declares OKF 0.2 or earlier, where a strict reader rejects them (#468).

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/glob | dependency | updated | 0.23.0 | 0.23.1 |
| @effected/markdown | dependency | updated | 0.29.0 | 0.30.0 |
| @okfit/core | dependency | updated | 0.14.0 | 0.15.0 |
| @okfit/profiles | dependency | updated | 0.15.2 | 0.16.0 |

## 0.21.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/profiles | dependency | updated | 0.15.1 | 0.15.2 |

## 0.21.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.4 | 4.1.5 |
| @effected/git | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/profiles | dependency | updated | 0.15.0 | 0.15.1 |
| effect | dependency | updated | 4.1.4 | 4.1.5 |

## 0.21.0

### Features

- The `ContextEnvelope` schema gains a `cli_version` field (`string | null`) and `contextEnvelope` accepts an optional `cliVersion`, `null` when the envelope is built outside the CLI.
- `QuerySelectionError` gains the reason `browse-needs-terminal`, used when `okfit query browse` runs without a terminal (exit 64).
- `okfit validate` and the MCP `validate_bundle` now report a `resource` or `sources[].resource` that exists locally but is gitignored (`resource-ignored`, error) or not yet tracked by git (`resource-untracked`, warning; not raised once the file is staged). A directory is tracked when the index lists a file under it, a path inside a submodule is judged against the submodule's own index, and a bundle outside a git repository is skipped.
- `RunOptions` gains `skipUntracked`. `skipProvenance` implies it, and the language server's `BundleSession` always sets it.

### Bug Fixes

- `okfit sync --staged` resolves repository-relative paths with `relativeWithin` and fails with `ConceptOutsideRepositoryError` for a concept or `log.md` that resolves outside the repository, instead of silently skipping it. Validate and session revalidate carry the new error in their failure unions.
- `okfit sync --staged` in index mode now renders `index.md` from the git index instead of the working tree. An untracked concept, or one removed with `git rm --cached`, is no longer listed in the committed index, directories holding only untracked concepts are dropped, and a tracked concept with unstaged edits renders its indexed title and description (#142).

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.5 | 0.14.0 |
| @okfit/profiles | dependency | updated | 0.14.7 | 0.15.0 |

## 0.20.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/config-file | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/glob | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.29.0 | 0.30.0 |
| @effected/xdg | dependency | updated | 0.21.0 | 0.22.0 |
| @okfit/core | dependency | updated | 0.13.4 | 0.13.5 |
| @okfit/profiles | dependency | updated | 0.14.6 | 0.14.7 |

## 0.20.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | 0.33.0 | 0.33.1 |

## 0.20.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | 0.32.1 | 0.33.0 |
| @effected/config-file | dependency | updated | 0.27.1 | 0.28.0 |
| @effected/glob | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/schemastore | dependency | updated | 0.32.0 | 0.33.0 |
| @effected/walker | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/xdg | dependency | updated | 0.20.1 | 0.21.0 |
| @okfit/core | dependency | updated | 0.13.3 | 0.13.4 |
| @okfit/profiles | dependency | updated | 0.14.5 | 0.14.6 |

## 0.20.4

### Build System

- Pins every `effect`, `@effect/*` and `@effected/*` runtime dependency to an exact version instead of a caret. An installed okfit now runs exactly the kit it was tested with: a newer kit patch reaches it only through a new okfit release, and okfit no longer conflicts with a host repository that has moved to a newer Effect or kit release.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.3 | 4.1.4 |
| @effected/app | dependency | updated | ^0.32.1 | 0.32.1 |
| @effected/config-file | dependency | updated | ^0.27.1 | 0.27.1 |
| @effected/files | dependency | updated | ^0.3.0 | 0.3.0 |
| @effected/git | dependency | updated | ^0.32.0 | 0.32.0 |
| @effected/glob | dependency | updated | ^0.21.0 | 0.21.0 |
| @effected/jsonc | dependency | updated | ^0.25.0 | 0.25.0 |
| @effected/kit | dependency | updated | ^0.14.0 | 0.14.0 |
| @effected/markdown | dependency | updated | ^0.29.0 | 0.29.0 |
| @effected/schemastore | dependency | updated | ^0.32.0 | 0.32.0 |
| @effected/source | dependency | updated | ^0.5.0 | 0.5.0 |
| @effected/store | dependency | updated | ^0.25.0 | 0.25.0 |
| @effected/toml | dependency | updated | ^0.20.0 | 0.20.0 |
| @effected/walker | dependency | updated | ^0.28.0 | 0.28.0 |
| @effected/xdg | dependency | updated | ^0.20.1 | 0.20.1 |
| @effected/yaml | dependency | updated | ^0.30.0 | 0.30.0 |
| effect | dependency | updated | 4.1.3 | 4.1.4 |

## 0.20.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.32.0 | ^0.32.1 |
| @effected/config-file | dependency | updated | ^0.27.0 | ^0.27.1 |
| @effected/walker | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/xdg | dependency | updated | ^0.20.0 | ^0.20.1 |
| @okfit/core | dependency | updated | 0.13.2 | 0.13.3 |
| @okfit/profiles | dependency | updated | 0.14.4 | 0.14.5 |

## 0.20.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ~4.1.2 | 4.1.3 |
| @effected/app | dependency | updated | ^0.31.2 | ^0.32.0 |
| @effected/config-file | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/files | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/git | dependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/glob | dependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/jsonc | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/kit | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/markdown | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/schemastore | dependency | updated | ^0.31.0 | ^0.32.0 |
| @effected/source | dependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/store | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/toml | dependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/walker | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/xdg | dependency | updated | ^0.19.2 | ^0.20.0 |
| @effected/yaml | dependency | updated | ^0.29.0 | ^0.30.0 |
| @okfit/core | dependency | updated | 0.13.1 | 0.13.2 |
| @okfit/profiles | dependency | updated | 0.14.3 | 0.14.4 |
| effect | dependency | updated | ~4.1.2 | 4.1.3 |

[#370][#370]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#370]: https://github.com/spencerbeggs/okfit/pull/370

## 0.20.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.31.1 | ^0.31.2 |
| @effected/config-file | dependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/files | dependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/glob | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/schemastore | dependency | updated | ^0.30.0 | ^0.31.0 |
| @effected/walker | dependency | updated | ^0.25.1 | ^0.26.0 |
| @effected/xdg | dependency | updated | ^0.19.1 | ^0.19.2 |
| @okfit/core | dependency | updated | 0.13.0 | 0.13.1 |
| @okfit/profiles | dependency | updated | 0.14.2 | 0.14.3 |

[#367][#367]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#367]: https://github.com/spencerbeggs/okfit/pull/367

## 0.20.0

### Breaking Changes

- `okfit sync`, `okfit verify` and `okfit mv` now refuse a concept file without write permission and leave it untouched. They used to replace a read-only file anyway, because the write went through a temp file and a rename.

- To keep writing to such a file, restore its write permission with `chmod u+w <file>` first.

### Bug Fixes

- `okfit verify` no longer leaves a stray temp file behind when writing a concept fails partway, and two concurrent runs no longer share one temp file name [#362][#362]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.31.0 | ^0.31.1 |
| @effected/config-file | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/glob | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/jsonc | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/kit | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/markdown | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/schemastore | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/source | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/store | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/toml | dependency | updated | ^0.19.0 | ^0.19.1 |
| @effected/walker | dependency | updated | ^0.25.0 | ^0.25.1 |
| @effected/xdg | dependency | updated | ^0.19.0 | ^0.19.1 |
| @effected/yaml | dependency | updated | ^0.28.0 | ^0.29.0 |
| @okfit/core | dependency | updated | 0.12.1 | 0.13.0 |
| @okfit/profiles | dependency | updated | 0.14.1 | 0.14.2 |
| @effected/files | dependency | added | — | ^0.1.0 |

[#362][#362]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#362]: https://github.com/spencerbeggs/okfit/pull/362

## 0.19.1

### Refactoring

- Imports the kit's engine library under its new name, `@effected/kit` (was `@effected/engine`). Exports and behaviour are unchanged. [#357][#357]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/engine | dependency | removed | ^0.11.0 | — |
| @effect/platform-node | dependency | updated | ~4.1.1 | ~4.1.2 |
| @effected/app | dependency | updated | ^0.30.0 | ^0.31.0 |
| @effected/config-file | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/git | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/glob | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/jsonc | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/markdown | dependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/schemastore | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/source | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/store | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/toml | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/walker | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/xdg | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/yaml | dependency | updated | ^0.27.0 | ^0.28.0 |
| @okfit/core | dependency | updated | 0.12.0 | 0.12.1 |
| @okfit/profiles | dependency | updated | 0.14.0 | 0.14.1 |
| effect | dependency | updated | ~4.1.1 | ~4.1.2 |
| @effected/kit | dependency | added | — | ^0.12.0 |

[#357][#357]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#357]: https://github.com/spencerbeggs/okfit/pull/357

## 0.19.0

### Breaking Changes

- `run`, `runSync`, the move, trust and validate programs, and `BundleSessionServices` now require `Digest.Digest` (from `effect/crypto`) instead of `Crypto.Crypto`, which Effect 4.1 removed. `OkfitPlatform` now provides `Digest` itself (via `NodeCrypto.layerDigest`), because `NodeServices.layer` no longer carries crypto. If you compose your own layers rather than using `OkfitPlatform`, add `NodeCrypto.layerDigest` from `@effect/platform-node`. Digests are byte-identical to before.

### Bug Fixes

- The overlay filesystem (`makeOverlayFileSystem` / `layerOverlayFileSystem`) now shadows Effect 4.1's `readDirectoryEntries`, so unsaved open documents are listed as `File` entries in directory reads.
- `changeSince` (the `okfit verify` change preview) reads its patch through `@effected/git`'s `Git.diffFile`, which pins colour, prefixes, context and algorithm, so user diff config no longer changes the preview. It no longer requires `ChildProcessSpawner`; every diff failure still surfaces as `GitCommandError`.
- `planMove` places a destination through `@effected/walker`'s `relativeWithin`. A destination whose containment cannot be proved (for example a permission error while resolving it) is now refused as `outside-bundle` instead of being resolved lexically.
- `okfit verify` refuses a concept whose content cannot be hashed (a frontmatter value holding an unpaired surrogate) with the new `VerifyContentUnhashableError` (exit 3), naming the field. Nothing is written. [#354][#354]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.7 | ~4.1.1 |
| @effected/app | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/config-file | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/engine | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/git | dependency | updated | ^0.27.0 | ^0.29.0 |
| @effected/glob | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/jsonc | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/markdown | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/schemastore | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/source | dependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/store | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/toml | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/walker | dependency | updated | ^0.22.0 | ^0.24.0 |
| @effected/xdg | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/yaml | dependency | updated | ^0.26.0 | ^0.27.0 |
| @okfit/core | dependency | updated | 0.11.8 | 0.12.0 |
| @okfit/profiles | dependency | updated | 0.13.0 | 0.14.0 |
| effect | dependency | updated | ^4.0.7 | ~4.1.1 |

[#354][#354]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#354]: https://github.com/spencerbeggs/okfit/pull/354

## 0.18.2

### Bug Fixes

- `okfit sync --staged` finds a repository defined only by `GIT_DIR` and `GIT_WORK_TREE`, with no `.git` on disk, by retrying with that environment honoured when the hook-safe lookup finds none.
- Error text renders through `ErrorText.describe`: a non-`Error` value without a `message` now appears as JSON rather than `[object Object]`.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.6 | ^4.0.7 |
| @effected/app | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/config-file | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/engine | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/git | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/glob | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/jsonc | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/markdown | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/schemastore | dependency | updated | ^0.26.3 | ^0.27.0 |
| @effected/store | dependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/toml | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/walker | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/xdg | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/yaml | dependency | updated | ^0.25.1 | ^0.26.0 |
| @okfit/core | dependency | updated | 0.11.7 | 0.11.8 |
| @okfit/profiles | dependency | updated | 0.12.0 | 0.13.0 |
| effect | dependency | updated | ^4.0.6 | ^4.0.7 |
| @effected/source | dependency | added | — | ^0.1.0 |

[#339][#339]

### Maintenance

- `okfit sync --staged` resolves the repository root with `@effected/git`'s hook-safe `repoRoot` in place of its own worktree walk. [#339][#339]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#339]: https://github.com/spencerbeggs/okfit/pull/339

## 0.18.1

### Bug Fixes

- The editor overlay (`layerOverlayFileSystem`, used by the language server and by `okfit validate --document`) now answers `lstat` for an open document as well as `stat`. `@effected/walker` 0.21 `lstat`s every entry it walks and skips one that is not found, so a new, unsaved concept was left out of the bundle and got no diagnostics until it was saved. [#334][#334]
- The interactive `okfit verify` picker now offers every drifted concept, whatever its type, alongside the unattested concepts of `require_verified` types. Before, a drifted Interface, Module or other non-required type got a `verified-drift` warning telling you to re-run `okfit verify`, but the picker never listed it. A concept of such a type that nobody has verified is still left out.
- `okfit verify --all` takes the same drifted concepts of any type. With `--type`, it still takes exactly the named types. [#334][#334]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.27.1 | ^0.28.0 |
| @effected/config-file | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/engine | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/git | dependency | updated | ^0.25.1 | ^0.26.0 |
| @effected/glob | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/jsonc | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/schemastore | dependency | updated | ^0.26.2 | ^0.26.3 |
| @effected/store | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/walker | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/xdg | dependency | updated | ^0.15.1 | ^0.16.0 |
| @okfit/core | dependency | updated | 0.11.6 | 0.11.7 |
| @okfit/profiles | dependency | updated | 0.11.0 | 0.12.0 |

[#334][#334]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#334]: https://github.com/spencerbeggs/okfit/pull/334

## 0.18.0

### Features

- The engine now re-exports the `AppDirs`, `Xdg` and `XdgEnvError` types from `@effected/xdg`. These are the services and the failure `OkfitPlatform` brings in. A front end whose commands require them can now name them through `@okfit/engine`. Before, TypeScript 7.1 rejected the inferred types of those commands with TS2883 ("cannot be named without a reference to ..."). Nothing changes at runtime. [#322][#322]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.27.0 | ^0.27.1 |
| @effected/config-file | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/git | dependency | updated | ^0.25.0 | ^0.25.1 |
| @effected/walker | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/xdg | dependency | updated | ^0.15.0 | ^0.15.1 |

[#322][#322]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#322]: https://github.com/spencerbeggs/okfit/pull/322

## 0.17.0

### Breaking Changes

- Removed `SyncStagedLogError`: `runSync` with `staged` now runs log mode instead of refusing it. Drop any `catchTag("SyncStagedLogError")` branch; there is nothing left to catch.

### Features

#### Staged log entries

- `runSync({ staged })` with log mode selected writes the commit's own `log.md` entry for each staged concept and re-adds `log.md` to the index, so a pre-commit hook no longer leaves the log one commit behind.

- The group date is the `staged.at` instant; the verb is `Added` for a path `HEAD` lacks and `Updated` otherwise

- Re-running for an amend, or a later ordinary sync, leaves the log `unchanged`

- A `log.md` with unstaged edits is skipped with reason `dirty` instead of being staged

### Bug Fixes

- `runSync({ staged })` from a linked worktree's pre-commit hook no longer stages a sub-directory index at a repo-root path (`decisions/index.md`) or misses the staged concepts; the repository root no longer comes from `git rev-parse --show-toplevel`, which names the bundle root when `GIT_DIR` is exported
- `runSync({ staged })` re-adds `index.md` and `log.md` at their real paths, like the concepts it re-adds, when the bundle root is reached through a symlink or the file is itself one [#320][#320]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/config-file | dependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/schemastore | dependency | updated | ^0.26.1 | ^0.26.2 |
| @effected/store | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/walker | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/xdg | dependency | updated | ^0.14.1 | ^0.15.0 |
| @effected/yaml | dependency | updated | ^0.25.0 | ^0.25.1 |
| @okfit/core | dependency | updated | 0.11.5 | 0.11.6 |
| @okfit/profiles | dependency | updated | 0.10.6 | 0.11.0 |

[#320][#320]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#320]: https://github.com/spencerbeggs/okfit/pull/320

## 0.16.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/config-file | dependency | updated | ^0.18.0 | ^0.19.1 |
| @effected/git | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/jsonc | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.20.0 | ^0.22.0 |
| @effected/schemastore | dependency | updated | ^0.25.0 | ^0.26.1 |
| @effected/store | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/toml | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/xdg | dependency | updated | ^0.13.0 | ^0.14.1 |
| @effected/yaml | dependency | updated | ^0.23.0 | ^0.25.0 |
| @okfit/core | dependency | updated | 0.11.4 | 0.11.5 |
| @okfit/profiles | dependency | updated | 0.10.5 | 0.10.6 |

[#316][#316]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#316]: https://github.com/spencerbeggs/okfit/pull/316

## 0.16.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.5 | ^4.0.6 |
| @effected/app | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/config-file | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/engine | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/git | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/glob | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/jsonc | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/markdown | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/schemastore | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/store | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/toml | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/walker | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/xdg | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/yaml | dependency | updated | ^0.22.0 | ^0.23.0 |
| @okfit/core | dependency | updated | 0.11.3 | 0.11.4 |
| @okfit/profiles | dependency | updated | 0.10.4 | 0.10.5 |
| effect | dependency | updated | ^4.0.5 | ^4.0.6 |

[#310][#310]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#310]: https://github.com/spencerbeggs/okfit/pull/310

## 0.16.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/markdown | dependency | updated | ^0.18.0 | ^0.19.0 |
| @okfit/core | dependency | updated | 0.11.2 | 0.11.3 |
| @okfit/profiles | dependency | updated | 0.10.3 | 0.10.4 |

[#303][#303]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#303]: https://github.com/spencerbeggs/okfit/pull/303

## 0.16.2

### Bug Fixes

- The overlay filesystem's `stat` for an unsaved editor buffer reports `dev` as a `bigint`, matching `FileSystem.File.Info` in effect 4.0.5. [#300][#300]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.4 | ^4.0.5 |
| @effected/app | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/config-file | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/engine | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/git | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/glob | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/jsonc | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/markdown | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/schemastore | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/store | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/toml | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/walker | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/xdg | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/yaml | dependency | updated | ^0.21.0 | ^0.22.0 |
| @okfit/core | dependency | updated | 0.11.1 | 0.11.2 |
| @okfit/profiles | dependency | updated | 0.10.2 | 0.10.3 |
| effect | dependency | updated | ^4.0.4 | ^4.0.5 |

[#300][#300]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#300]: https://github.com/spencerbeggs/okfit/pull/300

## 0.16.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.3 | ^4.0.4 |
| @effected/app | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/config-file | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/engine | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/git | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/glob | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/jsonc | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/markdown | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/schemastore | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/store | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/toml | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/walker | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/xdg | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/yaml | dependency | updated | ^0.20.0 | ^0.21.0 |
| @okfit/core | dependency | updated | 0.11.0 | 0.11.1 |
| @okfit/profiles | dependency | updated | 0.10.1 | 0.10.2 |
| effect | dependency | updated | ^4.0.3 | ^4.0.4 |

[#292][#292]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#292]: https://github.com/spencerbeggs/okfit/pull/292

## 0.16.0

### Features

#### Concept targets

- `Targets.resolve(args, bundle, cwd)` resolves any mix of absolute paths, cwd-relative paths and concept ids to concepts, all or nothing. A failure lists every bad argument, with a nearest-id suggestion where one exists, as one `TargetResolutionError` (exit 64). Pass `{ files: true }` to accept any bundle file, such as `index.md`.
- `runRevokeIds` revokes several concepts all or nothing.

#### Moving a concept

- `planMove`/`runMove` move a concept and rewrite every reference to it across the bundle, keeping each reference's spelling. Nothing is written unless every reference can be rewritten.
- `okfit mv` refuses to move the bundle's root project file (`MoveError` reason `project-file`) and refuses a destination that reaches outside the bundle through a symlinked directory.

### Bug Fixes

#### Sync and nested directories

- `okfit sync` now writes the missing `index.md` of a directory that holds only a nested directory, such as `topics/` after a concept moves to `topics/deep/`, so the link its parent index already carries no longer dangles.

#### Moving a concept

- `planMove` refuses (`MoveError` reason `unloaded-files`) while the bundle holds Markdown that did not load as a concept, since a link to the moved file inside it would be left stale; run `okfit validate` and fix those files first.
- `okfit mv` rebases an angle-bracketed body link whose path holds a space (`[x](<../docs/my file.md>)`) in a moved concept, and refuses rather than write a spaced path outside angle brackets.
- `Targets.resolve` accepts a bundle file whose name begins with two dots, such as `..draft.md`. [#284][#284]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node-shared | dependency | removed | 4.0.2 | — |
| @okfit/core | dependency | updated | 0.10.0 | 0.11.0 |
| @okfit/profiles | dependency | updated | 0.10.0 | 0.10.1 |

[#284][#284]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#284]: https://github.com/spencerbeggs/okfit/pull/284

## 0.15.0

### Breaking Changes

#### JSON envelopes

- `SyncEnvelope` mode results gain a `migrated` id list.
- `PublicationEnvelope.digests[].body_sha256` is renamed to `digests[].body` and now holds a 16-hex digest. A consumer of `okfit sync --publication --format json` must read `body`.
- `VerifyEnvelope` gains an optional `prior_integrity` (`content-changed`, `unbound` or `entry-superseded`), present only when the concept's prior human verification had drifted. The envelope does not report the new binding itself.
- `SkipReason` gains `integrity-unsupported` and `renders-unsupported`; an exhaustive switch over it must handle both.

#### Signatures

- `FrontmatterEdits.verified` and `FrontmatterEdits.verifiedWithStatus` take a required `content` argument, the content digest the new `integrity.verified` binding records.

- `selectAttestable`, `selectPickerCandidates` and `selectStaleCandidates` take a required `signals` map (`Trust.signals` from `@okfit/profiles`), so drifted concepts are offered again.

- Migration: compute the signals once per bundle with `Trust.signals(bundle, now)` and pass them through; compute `content` with `Derivation.contentDigest(concept.frontmatter.raw, source)`.

#### Concept summaries and filters

- `ConceptSummary` gains required `tier`, `integrity` and `stale` fields.
- `toConceptSummary(concept, signal)` now requires the concept's trust signal.
- `ConceptFilter.verified` changes from a boolean to `"current" | "unverified"`: `"current"` matches concepts whose verification still binds the content, `"unverified"` matches concepts never verified. `ConceptFilter` also gains `drifted` and `stale`.
- `ConceptQuery.list` takes a `signals` map.
- `queryGetEnvelope` input requires `drift`, and `QueryGetEnvelope.concept.drift` and `ContextEnvelope.trust` are required keys.
- `BundleSessionShape` gains a required `signals`, and `RunResult.signals` is required.

#### Trust signal on every result

- `RunResult.signals` and `BundleSessionShape.signals()` expose the per-concept trust signals computed for a run
- New `ContextTrust` export for the context trust summary
- New `TrustDrift` type with `toTrustDrift` and `signalFor` to turn a signal into a consumer-facing drift description
- `QueryGetEnvelope.concept.drift` reports why a verified concept drifted
- `ContextEnvelope.trust` carries a trust summary, built by the new `runContextTrust`
- New `loadPreviews` loads the diff previews the verify picker shows for drifted concepts [#280][#280]
- Trust signals honour the \[actors\].humans allow-list
- okfit verify, --revoke and the picker refuse a human that a non-empty \[actors\].humans does not list (HumanActorNotAllowedError, exit 3), and honour git config okfit.actor
- The prior_integrity and drift reason enums include actor-not-allowed [#281][#281]

#### Verify picker

- `PickerCandidate` gains `path` and `boundAt`. `path` is bundle-relative from `selectPickerCandidates` and `selectStaleCandidates`, and absolute from `loadPickerCandidates` and `loadStaleCandidates`.

- Migration: compute signals once per bundle (`RunResult.signals` or `BundleSessionShape.signals()`) and pass them to `toConceptSummary` and `ConceptQuery.list`. Replace `verified: true` with `verified: "current"` and `verified: false` with `verified: "unverified"`.

- `runVerify`, `runRevoke`, `runVerifyBatch`, `runVerifyIds`, `loadPickerCandidates` and `loadStaleCandidates` can now fail with `HumanActorNotAllowedError` and `ActorConfigInvalidError`.

### Features

- `okfit sync` stamps `integrity.generated.body` and migrates legacy `generated.body_sha256` and Publication `renders[].body_sha256` digests to the new family, counting migrated concepts
- Verify binds `integrity.verified { by, at, content }` to a digest of the body plus authored frontmatter
- Batch verify and the picker re-offer concepts that drifted since verification
- New exports: `runRevoke` (with `RevokeOptions`, `RevokeResult`), `RevokeEnvelope` and `revokeEnvelope`, `VerifyNothingToRevokeError`, `inspectDrift` (with `DriftInspection`), and `changeSince` (with `ChangeSince`) for the git diff since a concept was last verified [#278][#278]
- Trust signals honour the \[actors\].humans allow-list
- okfit verify, --revoke and the picker refuse a human that a non-empty \[actors\].humans does not list (HumanActorNotAllowedError, exit 3), and honour git config okfit.actor
- The prior_integrity and drift reason enums include actor-not-allowed [#281][#281]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.2 | 4.0.2 |
| @effect/platform-node-shared | dependency | updated | 4.0.2 | ^4.0.3 |
| @effected/app | dependency | updated | ^0.21.3 | ^0.21.3 |
| @effected/config-file | dependency | updated | ^0.14.3 | ^0.14.3 |
| @effected/engine | dependency | updated | ^0.4.1 | ^0.4.1 |
| @effected/git | dependency | updated | ^0.20.1 | ^0.20.1 |
| @effected/glob | dependency | updated | ^0.10.1 | ^0.10.1 |
| @effected/jsonc | dependency | updated | ^0.15.2 | ^0.15.2 |
| @effected/markdown | dependency | updated | ^0.15.2 | ^0.15.2 |
| @effected/schemastore | dependency | updated | ^0.21.5 | ^0.21.5 |
| @effected/store | dependency | updated | ^0.13.2 | ^0.13.2 |
| @effected/toml | dependency | updated | ^0.11.2 | ^0.11.2 |
| @effected/walker | dependency | updated | ^0.15.1 | ^0.15.1 |
| @effected/xdg | dependency | updated | ^0.9.1 | ^0.9.1 |
| @effected/yaml | dependency | updated | ^0.19.2 | ^0.19.2 |
| @okfit/core | dependency | updated | 0.9.2 | 0.10.0 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.10.0 |
| effect | dependency | updated | 4.0.2 | 4.0.2 |

[#282][#282]

[#277][#277]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#277]: https://github.com/spencerbeggs/okfit/pull/277

[#278]: https://github.com/spencerbeggs/okfit/pull/278

[#280]: https://github.com/spencerbeggs/okfit/pull/280

[#281]: https://github.com/spencerbeggs/okfit/pull/281

[#282]: https://github.com/spencerbeggs/okfit/pull/282

## 0.14.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.21.3 | ^0.21.4 |

[#273][#273]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#273]: https://github.com/spencerbeggs/okfit/pull/273

## 0.14.0

### Features

- Adds `selectStaleCandidates` and `loadStaleCandidates` for finding the concepts whose `stale_after` has passed, and a `VerifyIdsOptions.refreshStaleAfter` option that rolls `stale_after` forward and overwrites the actor's own `verified[].at` entry when re-attesting.
- Adds `planSync` and `applySyncPlan`, which split sync into a reviewable plan and its application. `runSync` behaves the same from the outside.
- `VerifySelectionError` gains a `dry-run-needs-verify` reason.
- `applySyncPlan` re-reads every target before writing and fails with the new exported `SyncPlanStaleError` if any target changed since `planSync`. The error names the changed files and nothing is written. `PendingWrite` gains an optional `before` field holding the plan-time contents. [#267][#267]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.9.1 | 0.9.2 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.9.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#267]: https://github.com/spencerbeggs/okfit/pull/267

## 0.13.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.21.2 | ^0.21.3 |

[#263][#263]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#263]: https://github.com/spencerbeggs/okfit/pull/263

## 0.13.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.1 | ^4.0.2 |
| @effected/schemastore | dependency | updated | ^0.21.1 | ^0.21.2 |
| effect | dependency | updated | ^4.0.1 | ^4.0.2 |

[#261][#261]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#261]: https://github.com/spencerbeggs/okfit/pull/261

## 0.13.0

### Features

- Add `FrontmatterEdits.verifiedWithStatus(source, entry, status)`, which appends a `verified` entry and sets `status` in a single edit set. Both changes land in one atomic edit, even when they insert at the same offset, so editors can verify a concept and mark it stable in one step. [#250][#250]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.0 | ^4.0.1 |
| @effected/app | dependency | updated | ^0.20.0 | ^0.21.2 |
| @effected/config-file | dependency | updated | ^0.14.0 | ^0.14.2 |
| @effected/engine | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/jsonc | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/markdown | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/schemastore | dependency | updated | ^0.20.0 | ^0.21.1 |
| @effected/store | dependency | updated | ^0.12.0 | ^0.13.1 |
| @effected/toml | dependency | updated | ^0.11.0 | ^0.11.1 |
| @effected/yaml | dependency | updated | ^0.19.0 | ^0.19.1 |
| @okfit/core | dependency | updated | 0.9.0 | 0.9.1 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.9.0 |
| effect | dependency | updated | ^4.0.0 | ^4.0.1 |

[#251][#251]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#250]: https://github.com/spencerbeggs/okfit/pull/250

[#251]: https://github.com/spencerbeggs/okfit/pull/251

## 0.12.0

### Features

- `validate` now runs the publication lints (`publication-drift`, `publication-orphan`), so the CLI, MCP server, and language server report them.
- `validate` also checks each Surface's resource glob and reports `surface-unmatched` when it matches no files. [#237][#237]
- Add `stampPublication`, which re-stamps one Publication's `renders` digests so a re-rendered page stops reporting `publication-drift`. `FrontmatterEdits` gains a `rendersDigests` edit to carry the new digests.
- Add `PublicationNotFoundError`, `NotAPublicationError`, and `SyncPublicationConflictError`; all map to exit code 64.
- The sync JSON envelope gains an optional `publication` member naming the page that was restamped. [#237][#237]

### Bug Fixes

- `okfit sync` now replaces a null-valued `generated` key (`generated:` alone or `generated: ~`) with the full block from `actors.agent`, instead of skipping the concept as `generated-unsupported` while `generated-missing` promised sync would create it. A tagged or anchored null (`!!null`, `&a ~`) is still skipped as unsupported. [#247][#247]
- `validate` now runs the publication lints only under the `software-project` profile, so a repository using `profile = "none"` that declares its own `Publication` type no longer gets them.
- `source-resource-missing` now treats an extglob resource such as `@(.github|docs)` as a pattern, as `surface-unmatched` does, instead of warning that the literal path does not exist.

### Performance

- `okfit sync` now replaces a null-valued `generated` key (`generated:` alone or `generated: ~`) with the full block from `actors.agent`, instead of skipping the concept as `generated-unsupported` while `generated-missing` promised sync would create it. A tagged or anchored null (`!!null`, `&a ~`) is still skipped as unsupported. [#247][#247]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.5 | 0.9.0 |
| @okfit/profiles | dependency | updated | 0.8.3 | 0.9.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#237]: https://github.com/spencerbeggs/okfit/pull/237

[#247]: https://github.com/spencerbeggs/okfit/pull/247

## 0.11.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.18.0 | ^0.20.0 |
| @okfit/core | dependency | updated | 0.8.4 | 0.8.5 |
| @okfit/profiles | dependency | updated | 0.8.3 | 0.8.3 |

[#235][#235]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#235]: https://github.com/spencerbeggs/okfit/pull/235

## 0.11.0

### Features

#### Verify an explicit list of concepts

- `runVerifyIds` verifies a given list of concept ids all-or-nothing: if any id cannot be attested, nothing is written. An optional `promote` flag moves drafts to stable in the same write (closes #214)
- `selectPickerCandidates` and `loadPickerCandidates` expose the concepts an interactive picker can offer, with `PickerCandidate`, `PickerCandidatesOptions` and `VerifyIdsOptions` for front ends

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.118 | ^4.0.0 |
| @effected/app | dependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/config-file | dependency | updated | ^0.13.1 | ^0.14.0 |
| @effected/engine | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/git | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/glob | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/jsonc | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/markdown | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/schemastore | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/store | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/toml | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/walker | dependency | updated | ^0.14.1 | ^0.15.0 |
| @effected/xdg | dependency | updated | ^0.8.2 | ^0.9.0 |
| @effected/yaml | dependency | updated | ^0.18.0 | ^0.19.0 |
| @okfit/core | dependency | updated | 0.8.3 | 0.8.4 |
| @okfit/profiles | dependency | updated | 0.8.2 | 0.8.3 |
| effect | dependency | updated | 4.0.0-rc.118 | ^4.0.0 |

[#225][#225]

### Other

- The `VerifySelectionError` no-selection message now ends "(run in a terminal to pick interactively)" [#225][#225]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#225]: https://github.com/spencerbeggs/okfit/pull/225

## 0.10.0

### Features

#### Verify sets status with the attestation

- `runVerify` takes an optional target status and splices it in the same write as the attestation; `VerifyEnvelope` gains `status: { from, to } | null`
- `selectAttestable` holds the batch selection rules once and now skips `deprecated` concepts, reporting the reason `deprecated` beside `draft` and `already-verified`

#### Concept queries

- `ConceptQuery` (`list`, `get`, `neighbors`) is the shared read-only query layer, with `QueryListEnvelope`, `QueryGetEnvelope` and `QueryNeighborsEnvelope` for front ends to render

### Bug Fixes

- `okfit verify` no longer drops a leading UTF-8 byte-order mark when it writes a concept back [#213][#213]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#213]: https://github.com/spencerbeggs/okfit/pull/213

## 0.9.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/xdg | dependency | updated | ^0.8.1 | ^0.8.2 |

[#209][#209]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#209]: https://github.com/spencerbeggs/okfit/pull/209

## 0.9.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.13.0 | ^0.13.1 |
| @effected/git | dependency | updated | ^0.18.1 | ^0.19.0 |
| @effected/walker | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/xdg | dependency | updated | ^0.8.0 | ^0.8.1 |
| @okfit/core | dependency | updated | 0.8.2 | 0.8.3 |
| @okfit/profiles | dependency | updated | 0.8.1 | 0.8.2 |

[#203][#203]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#203]: https://github.com/spencerbeggs/okfit/pull/203

## 0.9.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.16.0 | ^0.17.0 |
| @okfit/core | dependency | updated | 0.8.1 | 0.8.2 |
| @okfit/profiles | dependency | updated | 0.8.1 | 0.8.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.9.1

### Bug Fixes

- Declared the `@effected/*` peers that `@okfit/core` and `@okfit/profiles` require, so installs no longer satisfy them from whatever version sits at the consumer root [#196][#196]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/app | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/config-file | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/engine | dependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/git | dependency | updated | ^0.17.0 | ^0.18.1 |
| @effected/glob | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/jsonc | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/markdown | dependency | updated | ^0.12.1 | ^0.14.0 |
| @effected/store | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/toml | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/walker | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/xdg | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/yaml | dependency | updated | ^0.17.0 | ^0.18.0 |
| @okfit/core | dependency | updated | 0.8.0 | 0.8.1 |
| @okfit/profiles | dependency | updated | 0.8.0 | 0.8.1 |
| effect | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/schemastore | dependency | added | — | ^0.16.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#196]: https://github.com/spencerbeggs/okfit/pull/196

## 0.9.0

### Features

- `FrontmatterEdits` — a public, `Context`-free facade over the `okfit verify` splice machinery: `.status(source, status)` and `.verified(source, entry)` return `MarkdownEdit`s at whole-file offsets into `source` as passed (BOM included), so a caller can apply them directly or map them to editor ranges without adjustment. `.verified` matches `okfit verify`'s own splice byte for byte
- `UnsupportedFrontmatterError` — raised instead of a partial write when a frontmatter shape `FrontmatterEdits` cannot splice safely [#181][#181]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/markdown | dependency | updated | ^0.12.0 | ^0.12.1 |
| @effected/engine | dependency | added | — | ^0.1.0 |

[#186][#186]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#181]: https://github.com/spencerbeggs/okfit/pull/181

[#186]: https://github.com/spencerbeggs/okfit/pull/186

## 0.8.0

### Features

#### `source-resource-missing` now ranges at the offending value

- `lintResources`'s `source-resource-missing` diagnostic now ranges at the specific `resource` value that couldn't be resolved — the top-level `resource` field or the relevant `sources[i].resource` entry — instead of carrying no range, using `@okfit/core`'s new `DiagnosticRange.forFrontmatterPath`.

#### New `conceptFor` export

```ts
import { conceptFor } from "@okfit/engine";

const concept = conceptFor(bundle, absolutePath);
```

- Looks up the loaded concept at an absolute path already known to sit under `bundle.root`, returning `Option.none()` for a path outside the bundle, a reserved file, a non-markdown file, or one that never decoded into a concept. This is the same lookup `withFallbackRange` already used internally; it's now available to consumers that need to resolve an editor-reported path (a file URI, a hover position) back to its concept, such as `@okfit/lsp`. [#179][#179]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.4 | 0.8.0 |
| @okfit/profiles | dependency | updated | 0.7.5 | 0.8.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#179]: https://github.com/spencerbeggs/okfit/pull/179

## 0.7.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |
| @effected/app | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/config-file | dependency | updated | ^0.11.1 | ^0.12.0 |
| @effected/git | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/glob | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/jsonc | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/markdown | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/store | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/toml | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/walker | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/xdg | dependency | updated | ^0.6.1 | ^0.7.0 |
| @effected/yaml | dependency | updated | ^0.16.0 | ^0.17.0 |
| @okfit/core | dependency | updated | 0.7.3 | 0.7.4 |
| @okfit/profiles | dependency | updated | 0.7.4 | 0.7.5 |
| effect | dependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |

[#173][#173]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#173]: https://github.com/spencerbeggs/okfit/pull/173

## 0.7.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.11.0 | ^0.11.1 |
| @effected/walker | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/xdg | dependency | updated | ^0.6.0 | ^0.6.1 |
| @okfit/core | dependency | updated | 0.7.2 | 0.7.3 |
| @okfit/profiles | dependency | updated | 0.7.4 | 0.7.4 |

[#169][#169]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#169]: https://github.com/spencerbeggs/okfit/pull/169

## 0.7.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |
| @effected/app | dependency | updated | ^0.16.3 | ^0.17.0 |
| @effected/config-file | dependency | updated | ^0.10.1 | ^0.11.0 |
| @effected/git | dependency | updated | ^0.15.2 | ^0.16.0 |
| @effected/glob | dependency | updated | ^0.6.1 | ^0.7.0 |
| @effected/jsonc | dependency | updated | ^0.11.1 | ^0.12.0 |
| @effected/markdown | dependency | updated | ^0.10.1 | ^0.11.0 |
| @effected/store | dependency | updated | ^0.8.1 | ^0.9.0 |
| @effected/toml | dependency | updated | ^0.7.1 | ^0.8.0 |
| @effected/walker | dependency | updated | ^0.9.1 | ^0.10.0 |
| @effected/xdg | dependency | updated | ^0.5.3 | ^0.6.0 |
| @effected/yaml | dependency | updated | ^0.15.2 | ^0.16.0 |
| @okfit/core | dependency | updated | 0.7.1 | 0.7.2 |
| @okfit/profiles | dependency | updated | 0.7.3 | 0.7.4 |
| effect | dependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |

[#162][#162]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#162]: https://github.com/spencerbeggs/okfit/pull/162

## 0.7.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.16.2 | ^0.16.3 |
| @effected/config-file | dependency | updated | ^0.10.0 | ^0.10.1 |
| @effected/git | dependency | updated | ^0.15.1 | ^0.15.2 |
| @effected/glob | dependency | updated | ^0.6.0 | ^0.6.1 |
| @effected/jsonc | dependency | updated | ^0.11.0 | ^0.11.1 |
| @effected/markdown | dependency | updated | ^0.10.0 | ^0.10.1 |
| @effected/store | dependency | updated | ^0.8.0 | ^0.8.1 |
| @effected/toml | dependency | updated | ^0.7.0 | ^0.7.1 |
| @effected/walker | dependency | updated | ^0.9.0 | ^0.9.1 |
| @effected/xdg | dependency | updated | ^0.5.2 | ^0.5.3 |
| @effected/yaml | dependency | updated | ^0.15.1 | ^0.15.2 |

[#156][#156]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#156]: https://github.com/spencerbeggs/okfit/pull/156

## 0.7.1

### Bug Fixes

- fixes pnpm v12 clsure issues

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.0 | 0.7.1 |
| @okfit/profiles | dependency | updated | 0.7.2 | 0.7.3 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.7.0

### Breaking Changes

- `okfitConfigSchemaHost` and `SCHEMA_DIRECTIVE` are no longer exported; import them from `@okfit/core`, which now owns the config JSON Schema contract. The `schema:build` / `schema:check` scripts moved there too, and `@effected/schemastore` is no longer a dependency of this package. [#139][#139]

### Features

#### Version metadata on every JSON envelope

- Exports `ENGINE_VERSION`, now stamped as `engine_version` on every JSON envelope (`JsonEnvelope`, `JsonErrorEnvelope`, and the graph/stale/sync/verify envelopes) — the value to compare across reports produced by different front ends.
- Exports `Distribution` and `DistributionField`: every envelope also carries `distribution`, `{ name, version }` for the meta-package a bin was installed through (e.g. `@okfit/plugin`), or `null` for a direct install.
- `ContextEnvelope` gains `config_schema_version`, sourced from `@okfit/core`'s `CONFIG_SCHEMA_VERSION`.

#### `sync` creates a missing `generated:` block

- When `actors.agent` is configured, `runSync` now creates a `generated:` block for a concept that has none, attributed to that agent, instead of only reporting it skipped (issue #73). Digest drift is still decided first, before any provenance lookup, so an already-stamped, unchanged concept costs no git call.

#### `sync` walks git only for concepts that need it

- `runSync` no longer derives `Derivation.generatedAt` for every concept up front. It now walks history only for a concept whose recorded digest doesn't match its current body, or that log mode still needs (issue #21). On this repo's own bundle, `okfit sync --dry-run` drops from roughly 1.68s to 0.27s.

- One user-visible reclassification falls out of the digest-first reorder: a dirty (uncommitted) concept whose body digest still matches its recorded `generated.body_sha256` is now reported `unchanged` rather than `skipped: dirty`, since drift is decided before provenance is even looked at.

#### `sync --since` and `sync --staged`

- `SyncOptions` gains two new options:

- `logSince`: an inclusive `YYYY-MM-DD` floor for log mode; concepts committed on or after it are considered (default: the newest date already logged).

- `staged`: stamps only the concepts currently in the git index with a caller-given instant, instead of walking history, and re-adds what was written. Log mode cannot be combined with `staged` — attempting it fails with the new `SyncStagedLogError`.

- Log mode's window is now inclusive of the newest logged day (issue #18): a concept committed on a day that already has a `## YYYY-MM-DD` group is appended into that group instead of being dropped, deduped against the `Added`/`Updated` lines sync itself wrote so re-running over the same window never duplicates. Hand-written prose is never compared.

#### Batch verification: `runVerifyBatch`

- A new `runVerifyBatch` function attests every unverified concept whose type declares `require_verified`, optionally narrowed to specific types, in one pass — pairing with the CLI's new `verify --all`/`--type`. It returns a `VerifyBatchResult` (via the new `VerifyBatchOptions`/`VerifyBatchSkipReason` types) with per-concept written fragments and skip reasons (`"draft"` or `"already-verified"`). `VerifyBatchEnvelope`/`verifyBatchEnvelope` render it for `--format json`.

- The new `VerifySelectionError` is raised for a contradictory or empty verify selection (missing id/`--all`/`--type`, both given, or an unknown `--type`); like other usage errors it exits `64`.

- `SyncStagedLogError` and `VerifySelectionError` both carry `[Runtime.errorExitCode] = 64`, so `render/json.ts`'s `jsonError`/`JsonErrorEnvelope` now surface `exit_code: 64` for them under `--format json` — `JsonErrorEnvelope.exit_code` is `3 | 64`, no longer the literal `3`. [#141][#141]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.6.0 | 0.7.0 |
| @okfit/profiles | dependency | updated | 0.7.1 | 0.7.2 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#139]: https://github.com/spencerbeggs/okfit/pull/139

[#141]: https://github.com/spencerbeggs/okfit/pull/141

## 0.6.0

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.5.0 | 0.6.0 |
| @okfit/profiles | dependency | updated | 0.7.0 | 0.7.1 |

### Maintenance

- Changes generation and URL of schema to `@okfot/engine` package.

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.5.0

### Features

- `validate` now checks that every `resource` and `sources[].resource` value on a concept resolves to a real file, either relative to the concept's own directory or to the bundle root. URLs, scope descriptions, and glob patterns are recognized as descriptors and skipped, never resolved against the filesystem. This check is controlled by `@okfit/core`'s new `source-resource-missing` lint code and reports nothing when that code is set to `"off"`. [#120][#120]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.16.1 | ^0.16.2 |
| @effected/config-file | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/xdg | dependency | updated | ^0.5.1 | ^0.5.2 |
| @okfit/core | dependency | updated | 0.4.1 | 0.5.0 |
| @okfit/profiles | dependency | updated | 0.6.0 | 0.7.0 |

[#121][#121]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#120]: https://github.com/spencerbeggs/okfit/pull/120

[#121]: https://github.com/spencerbeggs/okfit/pull/121

## 0.4.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/profiles | dependency | updated | 0.5.0 | 0.6.0 |

## 0.4.0

### Features

- `okfit lint [path] [--config] [--format human|json] [--skip-provenance]` runs the same engine call as `okfit validate` but drops the conformance tier from what it collects and reports: exit `1` on a lint or profile error, `0` otherwise, never `2`, and its JSON envelope's `summary.conformance_errors` is always `0`.
- `okfit graph [path] [--config] [--format mermaid|dot|json]` renders the bundle's link graph — frontmatter path fields and body links, including dangling links — as a Mermaid flowchart (the default), GraphViz DOT, or a `GraphEnvelope` JSON document. Always exits `0`; loading never fails on content, so a bundle that fails `validate`'s conformance tier still graphs cleanly.
- `okfit stale [path] [--config] [--format human|json]` lists every concept whose `stale_after` instant has passed as of now (honouring `OKFIT_NOW`), sorted by id, each with how many whole days past it. A report, not a check: always exits `0`, printing a `StaleEnvelope` JSON document under `--format json`. [#93][#93]
- The `okfit validate --format json` envelope (and the MCP `validate_bundle` report, which reuses it) gains a `producer` field naming the package that produced the report: `okfit` from the CLI, `@okfit/mcp` from the MCP server. `okfit_version` was already that package's own version, so the two reports over one bundle legitimately differ there; `producer` labels why. [#91][#91]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.4.0 | 0.4.1 |
| @okfit/profiles | dependency | updated | 0.4.0 | 0.5.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#91]: https://github.com/spencerbeggs/okfit/pull/91

[#93]: https://github.com/spencerbeggs/okfit/pull/93

## 0.3.0

### Features

- The context envelope's `types[]` entries now carry `required`, `require_verified`, and `fields` — the constraints `validate` enforces for that type — instead of just `name`, `description`, and `guidance`. New exported schemas `ContextField` and `ContextFieldValue` describe one declared field and its enum values.

### Bug Fixes

- `init` now scaffolds `log.md` with a `# Log` title via `Derive.renderLog` instead of a bare entry, so the file's first line is a heading and passes markdownlint's MD041 in a repo that lints the bundle. [#64][#64]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | updated | ^0.16.0 | ^0.16.1 |
| @effected/config-file | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/git | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/walker | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/xdg | dependency | updated | ^0.5.0 | ^0.5.1 |
| @effected/yaml | dependency | updated | ^0.15.0 | ^0.15.1 |
| @okfit/core | dependency | updated | 0.3.1 | 0.4.0 |
| @okfit/profiles | dependency | updated | 0.3.1 | 0.4.0 |

[#64][#64]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#64]: https://github.com/spencerbeggs/okfit/pull/64

## 0.2.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |
| @effected/app | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/config-file | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/git | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/glob | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/jsonc | dependency | updated | ^0.9.0 | ^0.11.0 |
| @effected/markdown | dependency | updated | ^0.9.1 | ^0.10.0 |
| @effected/store | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/toml | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/walker | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/xdg | dependency | updated | ^0.4.1 | ^0.5.0 |
| @effected/yaml | dependency | updated | ^0.14.0 | ^0.15.0 |
| @okfit/core | dependency | updated | 0.3.0 | 0.3.1 |
| @okfit/profiles | dependency | updated | 0.3.0 | 0.3.1 |
| effect | dependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |

[#55][#55]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#55]: https://github.com/spencerbeggs/okfit/pull/55

## 0.2.0

### Breaking Changes

- `validate/run.ts#run`'s requirements channel now includes
  `Crypto.Crypto`, alongside the existing `FileSystem.FileSystem | Path.Path | Git | GitHistory`. A caller providing `NodeServices.layer`
  or `OkfitPlatform` (as `@okfit/mcp`'s `validateBundle.ts` and the CLI's
  `commands/validate.ts` already do) needs no change; only a caller
  assembling a narrower custom layer for `run` directly must add
  `Crypto.Crypto` to it. [#49][#49]

### Features

- `okfit sync --only generated` (and full `okfit sync`) now leaves a
  concept's `generated.at` untouched when its recorded
  `generated.body_sha256` still matches the current body — this is what
  stops a restamp commit after every squash or rebase merge (issue #19).
  Any other case (no recorded digest, or a mismatched one) writes both
  `generated.at` and `generated.body_sha256` together.
- `okfit verify`'s locate/splice pass generalized to handle both
  `generated.at` and `generated.body_sha256`: when a concept needs both
  fields freshly stamped at the same insertion point, the two edits merge
  into one rather than producing the "overlapping edits" case
  `MarkdownEdit.applyAll` treats as a programmer error.
- `okfit validate --skip-provenance` now narrows to skip only the
  git-derived fallback tier of the `generated-at-drift` lint (the
  date comparison used for a concept with no recorded
  `generated.body_sha256`). The pure, in-memory digest comparison still
  runs and still reports drift for a migrated concept even with the flag
  set — this is what lets an edit-time `validate` stay git-free while
  still catching an edited-but-unstamped body. Previously the flag
  dropped the `generated-at-drift` lint entirely.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.2.0 | 0.3.0 |
| @okfit/profiles | dependency | updated | 0.2.0 | 0.3.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#49]: https://github.com/spencerbeggs/okfit/pull/49

## 0.1.0

### Features

- New package. `@okfit/engine` holds the platform layer (`OkfitPlatform`, `OKFIT_APP_NAMESPACE`), config discovery and resolution, the JSON envelope contracts, and the validate/verify/sync/init/context programs that used to live inside `@okfit/cli`.

- `@okfit/cli` and `@okfit/mcp` are both direct consumers, each importing `@okfit/engine` rather than duplicating this logic or copy-contracting through the CLI

- Enforces its own boundary test: no file under `engine/src` may read `process`

- Assembles the same `OkfitPlatform` layer for both front ends, so the CLI and the MCP server resolve the same user-level config directory structurally [#28][#28]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#28]: https://github.com/spencerbeggs/okfit/pull/28
