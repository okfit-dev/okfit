# @okfit/lsp

## 0.20.3

### Bug Fixes

- A mistake under `[plugins]` in a user-level or system config, such as a name with a space in it, no longer stops okfit in every project on the machine. Only a project's config declares plugins, so okfit does not read that table and reports it once as ignored (`config-misplaced-key`). Any other mistake in such a file still fails the run.
- A long error from a plugin keeps its start and its end and loses its middle. It lost its end before, where the cause often stands.
- A plugin with many problems has as many of them named in full as fit, and the rest counted (`and 14 more`). [#869][#869]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.40.0 | 0.41.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#869]: https://github.com/okfit-dev/okfit/pull/869

## 0.20.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.39.3 | 0.40.0 |

## 0.20.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.28.0 | 0.28.1 |
| @okfit/engine | dependency | updated | 0.39.2 | 0.39.3 |
| @okfit/profiles | dependency | updated | 0.23.2 | 0.24.0 |

## 0.20.0

### Features

- `style-avoid` also reports the words of a concept's `title` and `description`. Until now it read the body alone, so a title could keep a word that its heading no longer had. The limits on the length of sentences and paragraphs still count the body only. [#854][#854]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.27.0 | 0.28.0 |
| @okfit/engine | dependency | updated | 0.39.1 | 0.39.2 |
| @okfit/profiles | dependency | updated | 0.23.1 | 0.23.2 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#854]: https://github.com/okfit-dev/okfit/pull/854

## 0.19.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.39.0 | 0.39.1 |

## 0.19.1

### Bug Fixes

- `sparse` in `[checkouts.<name>]` is a known key, so the editor gives no warning for it. [#848][#848]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.26.0 | 0.27.0 |
| @okfit/engine | dependency | updated | 0.38.0 | 0.39.0 |
| @okfit/profiles | dependency | updated | 0.23.0 | 0.23.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#848]: https://github.com/okfit-dev/okfit/pull/848

## 0.19.0

### Breaking Changes

#### A `[styles]` table in a config is not read

- The editor shows a `config-unknown-key` finding for it.

- **Migration:** put your rules in a plugin whose style extends `okfit/plain`, declare it in `[plugins.<name>]`, and write `style = "<plugin>/<style>"` under `[bundle]`.

### Features

- The editor shows the findings of style rules from plugins, each with the name of its rule at the end of the message.
- A bundle that selects `plain` gets more of them: words at `warn`, and long sentences, long paragraphs and "since" after a comma at `info`.
- `plugin-style-invalid` shows rules or styles of a plugin that do not fit together. [#844][#844]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.25.0 | 0.26.0 |
| @okfit/engine | dependency | updated | 0.37.0 | 0.38.0 |
| @okfit/profiles | dependency | updated | 0.22.0 | 0.23.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.18.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.36.0 | 0.37.0 |
| @okfit/profiles | dependency | updated | 0.21.0 | 0.22.0 |

## 0.18.0

### Breaking Changes

#### The server runs the plugins a config declares

- There is no permission step any more, and `profile-code-skipped` with its data for a quick fix is gone. A workspace the editor does not trust still runs no plugin.

- **Migration:** declare what was in `[bundle.profile]` as `[plugins.<name>]`, and choose its profile with `profile = "<name>/<profile>"`. Rename `[lint.software-project]` to `[lint.okfit]`. Set `load_plugins = false` in your user-level config if no project may run a plugin.

### Features

- An edit to the module of a plugin takes effect without a restart. A plugin whose new text does not load keeps its last good version, and `plugin-unloadable` says why on the config file.
- A plugin whose file does not exist yet is loaded when you create it. So is a package once it is installed in the project's own `node_modules`, or downloaded with `okfit plugins install`. [#835][#835]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.24.0 | 0.25.0 |
| @okfit/engine | dependency | updated | 0.35.0 | 0.36.0 |
| @okfit/profiles | dependency | updated | 0.20.0 | 0.21.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835

## 0.17.0

### Features

- A cited file that changed since a human verified the concept shows at the value that cites it, and in the hover. `Re-verify as` is offered on it.
- A checkout okfit submits from that has work left over is reported as `checkout-unsettled` (`warn`): a move that did not finish, a pull request that needs a person, or a record okfit cannot read. The message names the command to run next. It clears in the editor once `okfit bundles settle` has finished. [#828][#828]

### Bug Fixes

- A page of a bundle mounted from outside the workspace folder gets its diagnostics, hover, links and definitions when it is opened. Before, the server only looked at mounts inside the folder. [#830][#830]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.47.0 | 0.47.1 |
| @effected/files | dependency | updated | 0.18.0 | 0.18.1 |
| @effected/git | dependency | updated | 0.51.0 | 0.51.1 |
| @effected/glob | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/jsonc | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/kit | dependency | updated | 0.26.0 | 0.26.1 |
| @effected/lsp | dependency | updated | 0.17.0 | 0.17.1 |
| @effected/markdown | dependency | updated | 0.46.0 | 0.46.1 |
| @effected/markdown-lint | dependency | updated | 0.6.0 | 0.6.1 |
| @effected/schemastore | dependency | updated | 0.39.0 | 0.39.1 |
| @effected/source | dependency | updated | 0.6.0 | 0.6.1 |
| @effected/toml | dependency | updated | 0.26.0 | 0.26.1 |
| @effected/walker | dependency | updated | 0.41.0 | 0.41.1 |
| @effected/xdg | dependency | updated | 0.40.0 | 0.40.1 |
| @effected/yaml | dependency | updated | 0.36.0 | 0.36.1 |
| @okfit/core | dependency | updated | 0.23.0 | 0.24.0 |
| @okfit/engine | dependency | updated | 0.34.0 | 0.35.0 |
| @okfit/profiles | dependency | updated | 0.19.1 | 0.20.0 |

[#830][#830]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#828]: https://github.com/okfit-dev/okfit/pull/828

[#830]: https://github.com/okfit-dev/okfit/pull/830

## 0.16.0

### Features

- The bundle of a mounted code repository is served read-only, and `okfit/bundles` rows have `reason`, which says why a bundle is not mounted. [#818][#818]
- okfit reads git in a checkout of `kind = "path"` (the default) the way it reads it in the project's own repository. A working clone with ordinary settings, such as `commit.template` or `core.fsmonitor`, is now checked instead of refused, and no program its git config names is run. Its bundle then has findings in the editor instead of one error. [#820][#820]

### Bug Fixes

- The editor shows a mounted bundle's rejected config at the severity your `[lint] bundle_config_invalid` sets, as `okfit validate` does, and follows a change of it. [#827][#827]

### Performance

- `okfit-lsp` starts faster: the code it runs on is inside the package. The library entry is unchanged. [#827][#827]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.22.0 | 0.23.0 |
| @okfit/engine | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/profiles | dependency | updated | 0.19.0 | 0.19.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#818]: https://github.com/okfit-dev/okfit/pull/818

[#820]: https://github.com/okfit-dev/okfit/pull/820

[#827]: https://github.com/okfit-dev/okfit/pull/827

## 0.15.0

### Breaking Changes

- The language server looks for the config of a workspace folder no higher than the root of the git repository that holds the folder. A config above the repository is no longer used. [#770][#770]
- `makeRevalidatePublisher` needs a `Scope`. The folder refresh of a full revalidate runs in it, so none is still running when the scope has closed.
- `SessionRegistryShape` has three new members, `refreshFolders`, `refreshStalled` and `allowRetries`, and `warm` takes any number of folders. A registry of your own must add them.
- `RootSession` gains a required `fixesIn(file, text)`, which answers the diagnostics of a text that carry a fix. Code implementing a `RootSession` must supply it
- The package exports what an embedder or a client needs and nothing else: `serve`, `LspTransport`, `makeReferenceTransport`, `LspError`, `LSP_VERSION`, their types, and the names and shapes of okfit's own requests, notifications and commands (`OKFIT_COMMANDS`, `OKFIT_CODE_ACTION_KINDS`, `CONCEPTS_REQUEST`, `BUNDLES_REQUEST`, `BUNDLE_CHANGED_NOTIFICATION` and their results). The `register*` features, the session registry, the scheduler, the diagnostics publishers, the edit and convert helpers and the re-exported protocol types are internal. [#806][#806]

### Features

- A mounted bundle whose own `okfit.toml` says `[bundle] access = "read"` gets no edits: its actions are disabled with that file as the reason and commands into it are refused. A change of the key is picked up without a restart. A file of such a bundle that lies inside a writable one gets no edits either. [#790][#790]
- With `@betterleaks/sdk` installed in the workspace, the editor marks a secret in a Markdown file with `secret-detected`, in unsaved text too.
- The server logs a warning when a bundle was not checked for secrets, and an `okfit/bundles` row carries the reason in `secrets`. [#782][#782]
- The editor reports `software-project/publication-drift` for a page rendered from a concept of another mounted bundle, when that concept's body changed since the page was stamped. It sees a change in the other bundle when the page's bundle is next validated in full, not on each keystroke. [#811][#811]
- Each bundle in an `okfit/concepts` answer carries its `name`, whether it is the project's `own`, and its `access` (`read` or `read-write`)
- A new `okfit/bundles` request answers every declared bundle, present or not, with its state, purpose, description, concept count, why it is read-only and the checkout to mount when it is missing. It is advertised as `experimental.okfitBundles`
- `okfit/bundleChanged` has a third reason, `set`, sent once when a workspace folder's set gains or loses a bundle or a mounted bundle appears or goes. The server asks the editor to watch each declared checkout and mounted bundle directory and those above them (at most 256, a project's own declarations first), so mounting a checkout is noticed without a restart
- A finding with a fix offers it as a quick fix in any Markdown file of a bundle, such as most `markdown/<rule>` findings.
- `source.fixAll.okfit` applies every safe fix of a document in one edit, for an editor that fixes on save. [#785][#785]
- `SessionRegistryOptions.onStalled` is called once for a folder whose config files could not be read in time, and `onLateReadEnd` when such a read has ended and `refreshStalled` can try again.
- An open Markdown file gets the `hard-wrapped-paragraph` findings, their quick fixes and `source.fixAll.okfit` when the config turns the rule on. [#790][#790]
- A `shape-section-missing` diagnostic offers the quick fix `Insert section "<Name>"`, which adds the empty section where the type's shape orders it. In a read-only bundle the action is disabled and says why [#768][#768]
- The editor marks invisible characters in a Markdown file with `markdown/no-invisible-characters`. [#781][#781]
- The editor shows markdownlint findings as you type, for the rules a bundle's `[lint.markdown]` turns on. [#778][#778]
- The project's own markdown rules (`[markdown.custom_rules.<id>]`) report on open documents. Their module is watched, and the rules that loaded last stay in force after a bad edit of it. [#806][#806]
- The source action `Apply every safe OKF 0.3 fix in this bundle` (kind `source.okfit.migrate`, command `okfit.lsp.applyMigrationFixes`) makes the two safe migration fixes over a whole bundle as one `workspace/applyEdit`, over the open buffers. It has the guards of `okfit validate --target 0.3 --fix`: nothing for a read-only bundle, no edit to a file that is a link or changed meanwhile, and no version declaration unless every other fix is in the edit. It tells the user what it left out.
- A refused migration quick fix no longer names flags of the command line. [#806][#806]
- The editor shows `config-misplaced-key` for a `[profiles] allow_code = true` in a user-level or system config that a project config overrides, where it showed nothing. It is placed on the project's config and names the file. The setting still grants nothing there: put it in the project's `okfit.toml` or `okfit.local.toml`. [#774][#774]
- An open Markdown file outside every bundle that `[markdown] files` names gets the `markdown/*` findings, their quick fixes and `source.fixAll.okfit`. [#789][#789]
- A lint diagnostic carries two quick fixes, `Suppress <code> on this line` and `Suppress <code> in this file`, which write an `okfit-disable` comment. In a read-only bundle they are disabled. [#780][#780]
- The language server asks the client to watch the user and system config files (`config.toml` in the user's config directories and below `/etc/okfit`). A `[profiles] allow_code = false` written there holds profile code at once, with no restart
- The editor shows `style-sentence-length` and `style-avoid` while you type, in a bundle that selects a writing style with `[bundle] style`, and `shape-section-words` for a section with fewer words than its shape's `min_words`. [#806][#806]

### Bug Fixes

- A window that holds a project and, as a folder of its own, a checkout the project mounts no longer revalidates the shared bundle on every request, which made an editor refresh without end. The bundle counts as the project's own only when it is for every folder that serves it
- A bundle that several workspace folders serve takes its name, config and profile from one of them by a fixed rule: the first in workspace order that holds the code of its profile, else the first whose own bundle it is, else the first. A project that refuses the profile code of a bundle it mounts is not overruled by the checkout being open as a folder that allows it. Closing that folder, or editing its config, moves the bundle to the next one without a restart [#774][#774]
- A config file on a disk that does not answer no longer stops the server. After ten seconds, whatever the number of folders, the server goes on without it: the folder keeps the config it read last and the user is told once. When the slow read ends the folder is read again by itself, up to three times in a row, and served with the documents edited meanwhile. After that it is read again when a document is opened or saved or a file changes.
- The server closes at once while a folder's config is being read, also when other work waits behind that read.
- `shutdown` is answered within ten seconds whatever is still running.
- A slow read of a config no longer replaces what a later change of it gave.
- A workspace folder that is removed and added again at once stays served.
- When two workspace folders share a config file, its diagnostic is up to date again as soon as one of them is added or removed. It could stay on the file until the next save. [#790][#790]
- A profile whose files change without a pause is read again after two seconds. It was not read until the changes stopped
- An event for the grants file counts when the client reports it by the real path of a linked directory [#807][#807]
- An unreadable local config file is now a diagnostic on that file. It used to reach the log only
- A bundle set that cannot be built because a bundle's config or a directory cannot be read is now a diagnostic on the project config, when the folder has one, and its message names the path. It used to reach the log only
- The message of a failed read says which phase failed: reading the project config, reading the local config file, or building the bundle set [#768][#768]
- A bundle that one workspace folder mounts read-only stays read-only when the config of that folder stops loading, until it loads again or the folder is closed. The reason names the folder
- A bundle that one workspace folder mounts read-only stays read-only when the bundle's own config is broken
- A mounted bundle whose own config cannot be read is read-only until that config loads, also when another workspace folder has it as its own. The reason says that the config could not be read
- A bundle that one workspace folder mounts read-only stays read-only when it lies inside or around a bundle of another folder. The edit commands refuse its files and their code actions are disabled
- `okfit/bundles` and `okfit/concepts` show a bundle that lies inside a read-only one as read-only, as the edit commands treat it
- A link to a file of a read-only bundle is read-only too, wherever the link is
- Two workspace folders that spell one bundle in another letter case, on a disk that finds a name in any, now share its read-only access
- The text of a mounted bundle is still shown as another repository's while the config of the folder that mounts it does not load
- A config change that makes a bundle read-only applies as soon as the config is read. A command that is already running is refused, and sends no edit [#811][#811]
- Front matter with misplaced YAML, such as a first line indented further than the lines after it, is reported as `frontmatter-unparseable`. The indented line was dropped without a word before, so an indented `type` was reported as missing [#790][#790]
- A bundle's diagnostics no longer fail because of a bundle it does not reference [#766][#766]
- A bundle that one config change moves from one workspace folder to another stays served
- A bundle that one workspace folder mounts read-only stays read-only when a config change makes another folder that serves it load again [#811][#811]
- Hover and go to definition on a reference into another bundle see an unsaved change in that bundle before the server has validated it. [#807][#807]

### Performance

- A project with several mounted bundles is resolved once when a file in it changes or is saved, not once more for each bundle that is checked again. In a project with 11 bundles the diagnostics arrive in less than half the time [#811][#811]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.2.1 | 4.2.2 |
| @effected/config-file | dependency | updated | 0.43.2 | 0.47.0 |
| @effected/files | dependency | updated | 0.15.1 | 0.18.0 |
| @effected/git | dependency | updated | 0.49.4 | 0.51.0 |
| @effected/glob | dependency | updated | 0.27.1 | 0.28.0 |
| @effected/jsonc | dependency | updated | 0.27.0 | 0.28.0 |
| @effected/kit | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/lsp | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/markdown | dependency | updated | 0.43.0 | 0.46.0 |
| @effected/schemastore | dependency | updated | 0.38.2 | 0.39.0 |
| @effected/source | dependency | updated | 0.5.1 | 0.6.0 |
| @effected/toml | dependency | updated | 0.24.0 | 0.26.0 |
| @effected/walker | dependency | updated | 0.38.1 | 0.41.0 |
| @effected/xdg | dependency | updated | 0.36.2 | 0.40.0 |
| @effected/yaml | dependency | updated | 0.34.2 | 0.36.0 |
| @okfit/core | dependency | updated | 0.21.0 | 0.22.0 |
| @okfit/engine | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/profiles | dependency | updated | 0.18.0 | 0.19.0 |
| effect | dependency | updated | 4.2.1 | 4.2.2 |
| @effected/markdown-lint | dependency | added | — | 0.6.0 |

[#768][#768]

### Maintenance

- The repository moved to `okfit-dev/okfit`: the `repository`, `homepage` and `bugs` links in `package.json` now point at the new home [#761][#761]
- The language server leaves `private-concept-named` to `okfit validate`, as it does the other checks that ask git. [#785][#785]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#761]: https://github.com/okfit-dev/okfit/pull/761

[#766]: https://github.com/okfit-dev/okfit/pull/766

[#768]: https://github.com/okfit-dev/okfit/pull/768

[#770]: https://github.com/okfit-dev/okfit/pull/770

[#774]: https://github.com/okfit-dev/okfit/pull/774

[#778]: https://github.com/okfit-dev/okfit/pull/778

[#780]: https://github.com/okfit-dev/okfit/pull/780

[#781]: https://github.com/okfit-dev/okfit/pull/781

[#782]: https://github.com/okfit-dev/okfit/pull/782

[#785]: https://github.com/okfit-dev/okfit/pull/785

[#789]: https://github.com/okfit-dev/okfit/pull/789

[#790]: https://github.com/okfit-dev/okfit/pull/790

[#806]: https://github.com/okfit-dev/okfit/pull/806

[#807]: https://github.com/okfit-dev/okfit/pull/807

[#811]: https://github.com/okfit-dev/okfit/pull/811

## 0.14.0

### Breaking Changes

#### `sourceTextOf` is removed

- `sourceTextOf(bundle, file)` is no longer exported. Nothing in the package called it any more, and it returned the text only so callers could rescan it for line starts.

- **Migration:** read a concept's text from its loaded document, `bundle.concepts.get(id)?.document.source`, or call the new `sourceIndexOf(bundle, file)` when what you want is the concept's line index.

#### Renamed lint codes

- `publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` are published as `software-project/<code>`, with no aliases, and a diagnostic's `data.source` for them is `profile`. A client or a config that names the old codes must change.

- **Migration:** move `[lint] publication_drift` and `publication_orphan` to `[lint.software-project]`. The old keys are ignored, and the server reports each as `config-unknown-key` on the config file, naming the new home.

#### Profile code is held until the user grants it

- A profile named by `path` or `package` runs its code only when the project's config says `[profiles] allow_code = true` and the user has granted the repository with `okfit trust`. Until then the diagnostic `profile-code-skipped` (info) appears on the config file, with the reason and the command in its `data.held` (`reason` and `remedy`). Profiles that ship with okfit and profiles without a code module are not affected.

- The server also reads `initializationOptions.workspaceTrusted`. Absent or `true` means trusted; any other value (`false`, `"false"`, `0`, `null`) holds the code of every profile that is not built in, whatever the project's config says. A client for an editor with a restricted mode should send its trust state.

- **Migration:** run `okfit trust` in the repository, or set `OKFIT_TRUSTED_ROOTS` in the server's environment, to run the code of a profile you have reviewed. The server never grants.

### Features

- `sourceIndexOf(bundle, file)` returns the line index of the concept at a bundle-relative path: the loaded document's own, built once by its parse. It answers `undefined` when the path is not a concept id or not in the bundle.
- `toLspRange`, `toLspLocation` and `toLspDiagnostic` accept a `SourceIndex` as well as the file's text. Pass a line index wherever you convert more than one range over one file; a string is rescanned on every call, as before.
- A profile loaded from a path or a package is read again when its manifest or entry module changes, with no restart, and its findings (unloadable, contract unsupported, code skipped) appear on the config file. A profile that fails to load again keeps the last good one in force. The server asks a client that can register file watchers by relative pattern to watch those files, and a burst of change events is read once.
- The server reads the user's profile-code grants, the same ones the CLI and the MCP server read, and watches the grants file, so `okfit trust` or `okfit untrust` takes effect while the editor is open. [#691][#691]

### Performance

- Diagnostics, document links, definitions, references, inlay hints and hover convert their ranges through the loaded document's line index, and a batch of code-action edits shares one index over the buffer instead of rescanning it per edit. The positions sent to the editor are identical. [#684][#684]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.42.0 | 0.43.2 |
| @effected/files | dependency | updated | 0.13.0 | 0.15.1 |
| @effected/git | dependency | updated | 0.48.0 | 0.49.4 |
| @effected/glob | dependency | updated | 0.27.0 | 0.27.1 |
| @effected/kit | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/lsp | dependency | updated | 0.15.0 | 0.16.0 |
| @effected/markdown | dependency | updated | 0.41.0 | 0.43.0 |
| @effected/schemastore | dependency | updated | 0.37.4 | 0.38.2 |
| @effected/walker | dependency | updated | 0.38.0 | 0.38.1 |
| @effected/xdg | dependency | updated | 0.35.0 | 0.36.2 |
| @effected/yaml | dependency | updated | 0.34.1 | 0.34.2 |
| @okfit/core | dependency | updated | 0.20.0 | 0.21.0 |
| @okfit/engine | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/profiles | dependency | updated | 0.17.0 | 0.18.0 |

[#684][#684]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#684]: https://github.com/spencerbeggs/okfit/pull/684

[#691]: https://github.com/spencerbeggs/okfit/pull/691

## 0.13.0

### Features

- The `okfit.lsp.refresh` command takes the same arguments and gives the same answer as `okfit.lsp.revalidate` (`{ roots }`), and runs the same full revalidate with a refresh request. Every check that reads outside the bundle, git history for one, the disk for another, runs again against fresh answers, whatever its refresh policy says, for that revalidate only. An edit-tier revalidate leaves the request for the next full one.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/git | dependency | updated | 0.46.0 | 0.48.0 |
| @effected/glob | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.22.0 | 0.24.0 |
| @effected/lsp | dependency | updated | 0.13.0 | 0.15.0 |
| @effected/markdown | dependency | updated | 0.39.0 | 0.41.0 |
| @effected/walker | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/xdg | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/yaml | dependency | updated | 0.34.0 | 0.34.1 |
| @okfit/core | dependency | updated | 0.19.7 | 0.20.0 |
| @okfit/engine | dependency | updated | 0.30.2 | 0.31.0 |
| @okfit/profiles | dependency | updated | 0.16.13 | 0.17.0 |

[#671][#671]

### Maintenance

- The window's engine is built with `disabledChecks` holding `untracked` and `config-local-tracked`, in place of `untracked: false`. The two checks that ask git are still left to `okfit validate`, and the diagnostics a keystroke or a save publishes are unchanged. [#659][#659]
- Failure messages keep what git printed on `@effected/git` 0.47, which no longer puts git's stderr on an error's `message`. A mount, settle or submit failure, a project-root git error, the JSON error envelope and the CLI, MCP and LSP failure lines read the error's output where the kit now offers it, so they say what they said before, scrubbed as before. [#671][#671]
- `YamlFrontmatter` is imported from `@effected/markdown/yaml`, where the codec moved in `@effected/markdown` 0.40 [#678][#678]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#659]: https://github.com/spencerbeggs/okfit/pull/659

[#671]: https://github.com/spencerbeggs/okfit/pull/671

[#678]: https://github.com/spencerbeggs/okfit/pull/678

## 0.12.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.45.0 | 0.46.0 |
| @effected/markdown | dependency | updated | 0.38.0 | 0.39.0 |
| @okfit/core | dependency | updated | 0.19.6 | 0.19.7 |
| @okfit/engine | dependency | updated | 0.30.1 | 0.30.2 |
| @okfit/profiles | dependency | updated | 0.16.12 | 0.16.13 |

[#652][#652]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#652]: https://github.com/spencerbeggs/okfit/pull/652

## 0.12.0

### Features

#### A span per request and notification

- When OTLP export is on, `okfit-lsp` now opens one span for each LSP message it handles, so a trace shows which method caused the work and how long it took.

- Every request (`initialize`, `shutdown`, hover, definition, references, document links, code actions, inlay hints, `workspace/symbol`, `workspace/executeCommand`, `okfit/concepts`) runs under an `effected.lsp.LspTrace.request` span.

- Every notification except `textDocument/didChange` runs under an `effected.lsp.LspTrace.notification` span that covers the work it causes. The folder resolution on `textDocument/didOpen` is now a child of that span.

- Each span is a server span carrying one attribute, `effected.lsp.method`. Nothing from a message's parameters is recorded.

- A failed handler ends its span failed, with `error.type` set.

- `textDocument/didChange` opens no span, so a keystroke still adds no root. A debounced revalidate stays a root `Engine.dispatch` whichever message scheduled it. With no `OTEL_*` endpoint set, nothing changes.

- If a dashboard or alert assumed every root span from `okfit-lsp` is an `Engine.dispatch`, update it: the message spans are roots too. `OKFIT_TRACE_LEVEL=error` still exports no spans. [#646][#646]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/git | dependency | updated | 0.44.0 | 0.45.0 |
| @effected/glob | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/lsp | dependency | updated | 0.12.0 | 0.13.0 |
| @effected/schemastore | dependency | updated | 0.37.3 | 0.37.4 |
| @effected/walker | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/xdg | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/core | dependency | updated | 0.19.5 | 0.19.6 |
| @okfit/engine | dependency | updated | 0.30.0 | 0.30.1 |
| @okfit/profiles | dependency | updated | 0.16.11 | 0.16.12 |

[#645][#645]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#645]: https://github.com/spencerbeggs/okfit/pull/645

[#646]: https://github.com/spencerbeggs/okfit/pull/646

## 0.11.0

### Breaking Changes

#### The registry's session API is the window engine's

- The server now runs one engine per editor window, and the exported registry is bookkeeping over it. Code that embeds the registry changes as follows.

- `SessionHandle.session` is a `RootSession` (new, exported with `RootOutcome`) in place of `BundleSessionShape`. `SessionHandle.references` is gone: ask `registry.referenceContext(handle)` for what a handle's named references resolve against.

- `SessionRegistryShape.rebuild` and `check` are removed, and `refreshFolder` takes no `force` option. `refreshFolder` and `SessionLookup` report `changed` handles where they reported `rebuilt` ones.

- `SessionRegistryOptions.onRebuilt` is now `onEntryChanged`. `onConfigAccepted` is new, and `onResolve` receives the window's config rejections as a third argument. `SetResolution`'s `Failed` case carries a `range` (an `Option`).

- `SessionRegistryShape` gains `configChanged` and `refreshRoot`.

- `DiagnosticsFeature` loses `resyncFolder` and `adopt`, `PublisherLinks` loses `resync`, and `DiagnosticsPublisher.publishSet` takes the rejections as a third argument.

- **Migration:** a handle whose root's entry changed is now replaced in place and announced to `onEntryChanged`; nothing is disposed. `onDispose` runs only when a root stops being served.

### Features

#### A config edit that does not load keeps the last good config

- When a config file changes to text that does not load, the server no longer clears diagnostics. The last good config keeps serving every document, and the rejection is one diagnostic on the config file: `config-invalid` for a project or local config, `bundle-config-invalid` for a mounted bundle's own config. Fixing the file clears it. A new local config file that does not load, in a folder that already resolved, is shown the same way and the folder keeps its set. A folder that never had a good config shows one `config-invalid` on its config file and serves no bundle.

- `okfit/bundleChanged` reports `revalidated` for a config change. It reports `dropped` only when a root stops being served.

- When two workspace folders share one config file and an edit is usable by one folder and not the other, the folder that can use the new text serves from it while the file is still recorded as rejected.

- A config edit that loads and changes a bundle's entry replaces the root's handle and runs a full revalidate. Open buffers are kept. [#638][#638]

#### Export traces, metrics and logs over OTLP

- `okfit-lsp` exports its traces, metrics and logs over OTLP when the standard OpenTelemetry environment variables ask for it. There is no okfit config key and no flag.

- Set an endpoint, `OTEL_EXPORTER_OTLP_ENDPOINT` or a per-signal one such as `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, and name the exporter for each signal you want, for example `OTEL_TRACES_EXPORTER=otlp`. An endpoint alone exports nothing.

- `OTEL_EXPORTER_OTLP_HEADERS` carries a collector's key. `OTEL_SDK_DISABLED=true` turns export off.

- The service name is `okfit-lsp` and the service version is the server's own version.

- Spans are delivered on `shutdown` then `exit`, on `exit` without `shutdown` (which still exits `1`) and when stdin closes. A crash once the server is serving is logged, and no flush is promised for it.

- `OKFIT_TRACE_LEVEL` sets the trace level: `error` exports no spans, and an unrecognised value warns once on stderr and does not stop the server.

#### What does not change

- With no endpoint set, stdout, stderr and exit codes are as before and the exporter is never loaded.
- Stdout stays the framed language server wire. With a collector that is down, stdout and the exit code are unchanged, and the exporter may log a line of its own on stderr.
- A variable the exporter cannot read, such as an endpoint that is not a URL, turns telemetry off and the server serves normally. stderr gets one line that names the variable and never its value, for example `okfit: telemetry is off: OTEL_EXPORTER_OTLP_ENDPOINT is not valid`, or `okfit: telemetry is off: the exporter could not start` when no variable is at fault. All three signals are off then. The client is sent no message for it.

#### What the export carries

- A span that fails exports the error's tag in its status and in an `exception` event, with no message, no cause chain and no stack frames, so a config file path or an install location in an error message does not leave the machine. The kit's `TelemetryRedaction.layer` does this around the exporter, and the program's own stderr is unchanged. A log line's own text is not rewritten: with `OTEL_LOGS_EXPORTER=otlp`, okfit's own log lines are exported, and some of them name paths. Read this before pointing okfit at a collector you do not own. The server's warnings name bundle roots and workspace folders. With logs exported the server keeps its own log format on stderr.

- The server has no per-request span, so each document revalidation and each workspace resolve is a root span of its own. okfit's own spans are named `Module.operation`. Their attributes hold counts, ids and the bundle name, and on a session that succeeds no document text, document URI, workspace folder name or path appears on okfit's own spans. Spans the kit's libraries emit are named `effected.*`, are not okfit's, and record no filesystem location: the git spans can carry a ref and a repository-relative file path.

- Individual span names and attributes are not a contract and may change between releases. [#618][#618]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/files | dependency | updated | 0.12.0 | 0.13.0 |
| @effected/git | dependency | updated | 0.43.0 | 0.44.0 |
| @effected/kit | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/schemastore | dependency | updated | 0.37.2 | 0.37.3 |
| @effected/source | dependency | updated | 0.5.0 | 0.5.1 |
| @effected/xdg | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/core | dependency | updated | 0.19.4 | 0.19.5 |
| @okfit/engine | dependency | updated | 0.29.1 | 0.30.0 |
| @okfit/profiles | dependency | updated | 0.16.10 | 0.16.11 |

[#638][#638]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#618]: https://github.com/spencerbeggs/okfit/pull/618

[#638]: https://github.com/spencerbeggs/okfit/pull/638

## 0.10.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.2.0 | 4.2.1 |
| @effected/kit | dependency | updated | 0.20.0 | 0.21.0 |
| @okfit/core | dependency | updated | 0.19.3 | 0.19.4 |
| @okfit/engine | dependency | updated | 0.29.0 | 0.29.1 |
| @okfit/profiles | dependency | updated | 0.16.10 | 0.16.10 |
| effect | dependency | updated | 4.2.0 | 4.2.1 |

[#616][#616]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#616]: https://github.com/spencerbeggs/okfit/pull/616

## 0.10.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.38.0 | 0.39.0 |
| @effected/files | dependency | updated | 0.11.0 | 0.12.0 |
| @effected/git | dependency | updated | 0.42.0 | 0.43.0 |
| @effected/kit | dependency | updated | 0.19.0 | 0.20.0 |
| @effected/markdown | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/schemastore | dependency | updated | 0.37.1 | 0.37.2 |
| @effected/xdg | dependency | updated | 0.31.0 | 0.32.0 |
| @effected/yaml | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/core | dependency | updated | 0.19.2 | 0.19.3 |
| @okfit/engine | dependency | updated | 0.28.0 | 0.29.0 |
| @okfit/profiles | dependency | updated | 0.16.9 | 0.16.10 |

[#608][#608]

### Maintenance

- A migration fix refused for writing outside the bundle root is now detected with the kit's confinement predicate. The refusal message is unchanged. [#608][#608]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#608]: https://github.com/spencerbeggs/okfit/pull/608

## 0.10.0

### Features

- The language server serves every present bundle of the project's bundle set, not only the project's own: a document is answered by the bundle its path is in, so a mounted bundle gets diagnostics, hover, navigation and symbols, and a config that describes a set with no bundle of its own is served instead of ignored
- Each bundle reports its named-reference lints, and hover and go to definition follow a reference into another bundle. The findings of the set itself, such as a bundle whose `okfit.toml` does not parse, appear on the file they name
- A bundle in a read-only checkout is offered no code action or quick fix, and a command into it fails naming why; text from a mounted bundle is shown as one plain line and escaped in hover
- A mounted checkout whose own git config names a key okfit will not run git under now shows one `bundle-config-invalid` error on that bundle's root `index.md`, and none of the programs the config names run [#588][#588]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/files | dependency | updated | 0.10.0 | 0.11.0 |
| @effected/git | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/kit | dependency | updated | 0.18.0 | 0.19.0 |
| @effected/schemastore | dependency | updated | 0.37.0 | 0.37.1 |
| @effected/walker | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/xdg | dependency | updated | 0.30.0 | 0.31.0 |
| @okfit/core | dependency | updated | 0.19.1 | 0.19.2 |
| @okfit/engine | dependency | updated | 0.27.1 | 0.28.0 |
| @okfit/profiles | dependency | updated | 0.16.8 | 0.16.9 |
| @effected/workspaces | devDependency | updated | ^0.51.0 | ^0.51.1 |

### Maintenance

- Log lines, refusals and set messages that quote another repository's files are cleaned by the kit's `UntrustedText`, with the caps they had [#588][#588]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#588]: https://github.com/spencerbeggs/okfit/pull/588

## 0.9.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/files | dependency | updated | 0.9.0 | 0.10.0 |
| @effected/git | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/glob | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/jsonc | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/lsp | dependency | updated | 0.11.0 | 0.12.0 |
| @effected/markdown | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/schemastore | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/toml | dependency | updated | 0.23.0 | 0.24.0 |
| @effected/walker | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/xdg | dependency | updated | 0.29.0 | 0.30.0 |
| @effected/yaml | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/core | dependency | updated | 0.19.0 | 0.19.1 |
| @okfit/engine | dependency | updated | 0.27.0 | 0.27.1 |
| @okfit/profiles | dependency | updated | 0.16.7 | 0.16.8 |

[#586][#586]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#586]: https://github.com/spencerbeggs/okfit/pull/586

## 0.9.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.26.0 | 0.27.0 |

## 0.9.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/files | dependency | updated | 0.8.1 | 0.9.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/lsp | dependency | updated | 0.10.0 | 0.11.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/schemastore | dependency | updated | 0.35.1 | 0.36.0 |
| @effected/toml | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/xdg | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/yaml | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/core | dependency | updated | 0.18.0 | 0.19.0 |
| @okfit/engine | dependency | updated | 0.25.1 | 0.26.0 |
| @okfit/profiles | dependency | updated | 0.16.5 | 0.16.7 |
| effect | dependency | updated | 4.1.7 | 4.2.0 |

[#572][#572]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#572]: https://github.com/spencerbeggs/okfit/pull/572

## 0.9.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/files | dependency | updated | 0.8.1 | 0.9.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/lsp | dependency | updated | 0.10.0 | 0.11.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/schemastore | dependency | updated | 0.35.1 | 0.36.0 |
| @effected/toml | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/xdg | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/yaml | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/core | dependency | updated | 0.18.0 | 0.18.1 |
| @okfit/engine | dependency | updated | 0.25.1 | 0.25.2 |
| @okfit/profiles | dependency | updated | 0.16.5 | 0.16.6 |
| effect | dependency | updated | 4.1.7 | 4.2.0 |

### Maintenance

- Runs on Effect 4.2.0, with no change to the server's protocol or commands.

## 0.9.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.17.1 | 0.18.0 |
| @okfit/engine | dependency | updated | 0.25.0 | 0.25.1 |
| @okfit/profiles | dependency | updated | 0.16.4 | 0.16.5 |

## 0.9.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.24.1 | 0.25.0 |
| @okfit/profiles | dependency | updated | 0.16.3 | 0.16.4 |

## 0.9.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/files | dependency | updated | 0.7.0 | 0.8.0 |
| @effected/git | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/kit | dependency | updated | 0.15.0 | 0.16.0 |
| @effected/markdown | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/schemastore | dependency | updated | 0.35.0 | 0.35.1 |
| @effected/toml | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/xdg | dependency | updated | 0.27.0 | 0.28.0 |
| @okfit/core | dependency | updated | 0.17.0 | 0.17.1 |
| @okfit/engine | dependency | updated | 0.24.0 | 0.24.1 |
| @okfit/profiles | dependency | updated | 0.16.2 | 0.16.3 |

## 0.9.0

### Features

- Part of [#443][#443]; delivers [#452][#452].

- The language server reloads a bundle's session when `okfit.local.toml` (or its two other spellings) changes, the way it does for the project config.

- A config that declares a bundle set and no bundle of its own gets no session. The server logs once that it serves one bundle, and publishes no diagnostics for that folder.

- A `[bundle] path` that goes through a link stored in a declared checkout that leaves it gets no session either; the server logs the finding once.

### Bug Fixes

- A migration fix edit is now one minimal range replacement. Identical texts produce an empty edit list, and a surrogate pair or `\r\n` is never split.
- A migration fix whose file cannot be re-read says why, in one of three texts: it links out of the bundle, it is a link to a file inside the bundle, or it changed while it was read.
- The migration quick fix's re-read of a file that is not open refuses a non-UTF-8 file by name rather than reading it leniently.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.31.1 | 0.34.0 |
| @effected/git | dependency | updated | 0.34.0 | 0.36.0 |
| @effected/kit | dependency | updated | 0.14.0 | 0.15.0 |
| @effected/lsp | dependency | updated | 0.9.1 | 0.10.0 |
| @effected/markdown | dependency | updated | 0.32.0 | 0.34.0 |
| @effected/schemastore | dependency | updated | 0.33.2 | 0.35.0 |
| @effected/toml | dependency | updated | 0.20.0 | 0.21.0 |
| @effected/walker | dependency | updated | 0.32.0 | 0.33.0 |
| @effected/xdg | dependency | updated | 0.24.0 | 0.27.0 |
| @okfit/core | dependency | updated | 0.16.0 | 0.17.0 |
| @okfit/engine | dependency | updated | 0.23.0 | 0.24.0 |
| @okfit/profiles | dependency | updated | 0.16.1 | 0.16.2 |
| @effected/files | dependency | added | — | 0.7.0 |

### Maintenance

- `@okfit/lsp` now depends on `@effected/files`, which it uses to re-read a file with a confined, strictly decoded read.

[#443]: https://github.com/spencerbeggs/okfit/issues/443

[#452]: https://github.com/spencerbeggs/okfit/issues/452

## 0.8.0

### Breaking Changes

- An embedder that calls the feature registrars directly must pass the open-document memory, so ranges can be mapped for a BOM buffer. `registerConcepts` is unchanged.

- `registerNavigation`, `registerHover`, `registerInlayHints` and `registerWorkspaceSymbols` take a required `documents` parameter

- `makeRevalidatePublisher` takes a required second parameter, `documents: OpenDocuments`

- `registerCommands` now needs `FileSystem` and `Path` in its environment

```ts
registerHover(transport, registry, documents)
```

### Features

#### OKF 0.3 migration report

- A bundle that reads as older than OKF 0.3 now shows the migration report as diagnostics, with no setting to turn on and none to turn off; a current bundle never shows it. An existing v0.2 or undeclared bundle therefore shows warnings as soon as it is opened in the editor (a version finding on `index.md` plus one per root-only link), and VS Code's OKF language status item turns to a warning for it, until the bundle declares `okf_version: "0.3"` (#489).

#### Quick fixes

- A diagnostic for a fixable finding carries `data.fix`, the fix kind
- Each fixable finding gets a quick fix that runs the new command `okfit.lsp.applyMigrationFix`, which plans the fix over the open buffers and sends one versioned `workspace/applyEdit`. It refuses with the engine's own wording rather than apply a link out of the bundle, a file changed since load, or a version fix while a root-only link remains

#### Inlay hints

- The inlay hint for a concept whose `status` is not in the vocabulary sits on the `status` line and says the value is not recognised (#465)

### Bug Fixes

- `okfit.lsp.applyMigrationFix` runs one at a time, so two quick fixes on an unopened file no longer both insert a `/` and produce `//`; the second finds nothing left to fix
- A quick fix on a file that is a symbolic link is refused, with the engine's wording, rather than rewriting the file it points to
- A buffer that starts with a BOM is a concept: diagnostics, hints, hover, navigation, code actions and commands work on it, with ranges in the editor's coordinates and edits that never cover or double the BOM (#532)
- The reason text for a `future` not-current stamp now says to run `okfit sync`, which re-stamps it to now (commit any edits to it first)

### Refactoring

- The config path and the `generated.at` tolerance text now come from the engine and core. No behaviour change (#506)

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.5 | 4.1.7 |
| @effected/config-file | dependency | updated | 0.29.0 | 0.31.1 |
| @effected/lsp | dependency | updated | 0.9.0 | 0.9.1 |
| @effected/markdown | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/schemastore | dependency | updated | 0.33.1 | 0.33.2 |
| @effected/walker | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/xdg | dependency | updated | 0.22.0 | 0.24.0 |
| @effected/yaml | dependency | updated | 0.30.0 | 0.31.0 |
| @okfit/core | dependency | updated | 0.15.0 | 0.16.0 |
| @okfit/engine | dependency | updated | 0.22.0 | 0.23.0 |
| @okfit/profiles | dependency | updated | 0.16.0 | 0.16.1 |
| effect | dependency | updated | 4.1.5 | 4.1.7 |

### Maintenance

- The editor's absent-value test for the legacy `timestamp` and the derived status now uses `Concept.isAbsent` from `@okfit/core`, with no change in behaviour (#466)
- The editor reads a concept's frontmatter fence with `FrontmatterSource.split(text, { bom: "skip" })` instead of slicing off a leading BOM and shifting offsets back, with every range unchanged

## 0.7.0

### Breaking Changes

- The `status` of a concept on the `okfit/concepts` wire changed meaning. It was the typed `Status`, `undefined` when the concept wrote none or a value outside the vocabulary. It is now the derived status (OKF 0.3 section 5.4): `"stable"` for an absent, `null` or empty status, and the new `"unknown"` for a value outside the vocabulary (the text is in `rawStatus`). A client built against the previous server that reads an absent `status` as "none written" must use `explicitStatus` instead; `ConceptSummary.status` is typed `DerivedStatus` rather than `Status | undefined`.

- Trust tiers now follow OKF 0.3 §5.3: only verification events dated at or after a concept's last change count. A concept verified before its last change used to read `human-reviewed` or `machine-confirmed` and now reads `unverified`, in hover, in the inlay hint and on the `okfit/concepts` wire. The inlay hint names the newest current human verifier. Re-verify such concepts with `okfit verify`.

- The verify code action and command are no longer offered, and are refused, when they would write a verification dated before the concept's `generated.at`; the refusal message says to check the clock.

- The verify action reads the `x-okfit-integrity.verified` binding and refuses a concept that still carries the old `integrity` block, with a message to run `okfit sync`.

- Hover on a profile field key shows the description of the `x-okfit-` prefixed field.

- Run `okfit sync` once per bundle; until then the old block is not seen and earlier verifications show as drifted.

### Features

- When a concept has an unknown status or is not current, the server returns the verify code action as disabled, with the reason. This applies only to a client that advertises `disabledSupport`; other clients still get no action.
- New export `CodeActionOptions`, an optional argument of `registerCodeActions`.
- An unknown status is shown with its raw value; verify actions and the verify-and-mark-stable command refuse it.
- Concept summaries carry a derived `status` and `rawStatus`, and `explicitStatus`, whether the concept writes a `status` at all.
- Repository resources are bounded by the project root; a value outside it is shown as an `info` diagnostic.
- The "already verified" check now reads `generated`, so a concept verified before its last change is offered the verify action again.

### Bug Fixes

- A bundle-level diagnostic and the root `index.md`'s own are published together, so one no longer replaces the other.
- The stale-version warning names the config file.
- The "not current" message for Mark verified says how far ahead the `generated.at` is, and what to do about it.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/glob | dependency | updated | 0.23.0 | 0.23.1 |
| @effected/markdown | dependency | updated | 0.29.0 | 0.30.0 |
| @okfit/core | dependency | updated | 0.14.0 | 0.15.0 |
| @okfit/engine | dependency | updated | 0.21.2 | 0.22.0 |
| @okfit/profiles | dependency | updated | 0.15.2 | 0.16.0 |

## 0.6.13

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/engine | dependency | updated | 0.21.1 | 0.21.2 |
| @okfit/profiles | dependency | updated | 0.15.1 | 0.15.2 |

## 0.6.12

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.4 | 4.1.5 |
| @effected/git | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/engine | dependency | updated | 0.21.0 | 0.21.1 |
| @okfit/profiles | dependency | updated | 0.15.0 | 0.15.1 |
| effect | dependency | updated | 4.1.4 | 4.1.5 |

## 0.6.11

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.5 | 0.14.0 |
| @okfit/engine | dependency | updated | 0.20.7 | 0.21.0 |
| @okfit/profiles | dependency | updated | 0.14.7 | 0.15.0 |

## 0.6.10

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/glob | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.29.0 | 0.30.0 |
| @effected/xdg | dependency | updated | 0.21.0 | 0.22.0 |
| @okfit/core | dependency | updated | 0.13.4 | 0.13.5 |
| @okfit/engine | dependency | updated | 0.20.6 | 0.20.7 |
| @okfit/profiles | dependency | updated | 0.14.6 | 0.14.7 |

## 0.6.9

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | 0.33.0 | 0.33.1 |
| @okfit/engine | dependency | updated | 0.20.5 | 0.20.6 |

## 0.6.8

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.27.1 | 0.28.0 |
| @effected/glob | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/schemastore | dependency | updated | 0.32.0 | 0.33.0 |
| @effected/walker | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/xdg | dependency | updated | 0.20.1 | 0.21.0 |
| @okfit/core | dependency | updated | 0.13.3 | 0.13.4 |
| @okfit/engine | dependency | updated | 0.20.4 | 0.20.5 |
| @okfit/profiles | dependency | updated | 0.14.5 | 0.14.6 |

## 0.6.7

### Build System

- Pins every `effect`, `@effect/*` and `@effected/*` runtime dependency to an exact version instead of a caret. An installed okfit now runs exactly the kit it was tested with: a newer kit patch reaches it only through a new okfit release, and okfit no longer conflicts with a host repository that has moved to a newer Effect or kit release.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.3 | 4.1.4 |
| @effected/config-file | dependency | updated | ^0.27.1 | 0.27.1 |
| @effected/git | dependency | updated | ^0.32.0 | 0.32.0 |
| @effected/glob | dependency | updated | ^0.21.0 | 0.21.0 |
| @effected/jsonc | dependency | updated | ^0.25.0 | 0.25.0 |
| @effected/kit | dependency | updated | ^0.14.0 | 0.14.0 |
| @effected/lsp | dependency | updated | ^0.9.0 | 0.9.0 |
| @effected/markdown | dependency | updated | ^0.29.0 | 0.29.0 |
| @effected/schemastore | dependency | updated | ^0.32.0 | 0.32.0 |
| @effected/source | dependency | updated | ^0.5.0 | 0.5.0 |
| @effected/toml | dependency | updated | ^0.20.0 | 0.20.0 |
| @effected/walker | dependency | updated | ^0.28.0 | 0.28.0 |
| @effected/xdg | dependency | updated | ^0.20.1 | 0.20.1 |
| @effected/yaml | dependency | updated | ^0.30.0 | 0.30.0 |
| @okfit/engine | dependency | updated | 0.20.3 | 0.20.4 |
| effect | dependency | updated | 4.1.3 | 4.1.4 |

## 0.6.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.27.0 | ^0.27.1 |
| @effected/walker | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/xdg | dependency | updated | ^0.20.0 | ^0.20.1 |
| @okfit/core | dependency | updated | 0.13.2 | 0.13.3 |
| @okfit/engine | dependency | updated | 0.20.2 | 0.20.3 |
| @okfit/profiles | dependency | updated | 0.14.4 | 0.14.5 |

## 0.6.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ~4.1.2 | 4.1.3 |
| @effected/config-file | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/git | dependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/glob | dependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/jsonc | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/kit | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/lsp | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/markdown | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/schemastore | dependency | updated | ^0.31.0 | ^0.32.0 |
| @effected/source | dependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/toml | dependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/walker | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/xdg | dependency | updated | ^0.19.2 | ^0.20.0 |
| @effected/yaml | dependency | updated | ^0.29.0 | ^0.30.0 |
| @okfit/core | dependency | updated | 0.13.1 | 0.13.2 |
| @okfit/engine | dependency | updated | 0.20.1 | 0.20.2 |
| @okfit/profiles | dependency | updated | 0.14.3 | 0.14.4 |
| effect | dependency | updated | ~4.1.2 | 4.1.3 |

[#370][#370]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#370]: https://github.com/spencerbeggs/okfit/pull/370

## 0.6.4

### Build System

- Builds with `effected package build` instead of `@savvy-web/bundler`. The published artifact's shape and paths are unchanged.
- Each bin entry registers tsx itself when it runs as TypeScript source; the published JavaScript is unaffected. [#367][#367]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/glob | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/schemastore | dependency | updated | ^0.30.0 | ^0.31.0 |
| @effected/walker | dependency | updated | ^0.25.1 | ^0.26.0 |
| @effected/xdg | dependency | updated | ^0.19.1 | ^0.19.2 |
| @okfit/core | dependency | updated | 0.13.0 | 0.13.1 |
| @okfit/engine | dependency | updated | 0.20.0 | 0.20.1 |
| @okfit/profiles | dependency | updated | 0.14.2 | 0.14.3 |

[#367][#367]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#367]: https://github.com/spencerbeggs/okfit/pull/367

## 0.6.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/glob | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/jsonc | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/kit | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/markdown | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/schemastore | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/source | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/toml | dependency | updated | ^0.19.0 | ^0.19.1 |
| @effected/walker | dependency | updated | ^0.25.0 | ^0.25.1 |
| @effected/xdg | dependency | updated | ^0.19.0 | ^0.19.1 |
| @effected/yaml | dependency | updated | ^0.28.0 | ^0.29.0 |
| @okfit/core | dependency | updated | 0.12.1 | 0.13.0 |
| @okfit/engine | dependency | updated | 0.19.1 | 0.20.0 |
| @okfit/profiles | dependency | updated | 0.14.1 | 0.14.2 |

[#362][#362]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#362]: https://github.com/spencerbeggs/okfit/pull/362

## 0.6.2

### Refactoring

- Imports the kit's engine library under its new name, `@effected/kit` (was `@effected/engine`), including the `ProcessGuard` the server runs under. Behaviour is unchanged. [#357][#357]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/engine | dependency | removed | ^0.11.0 | — |
| @effect/platform-node | dependency | updated | ~4.1.1 | ~4.1.2 |
| @effected/config-file | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/git | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/glob | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/jsonc | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/lsp | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/markdown | dependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/schemastore | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/source | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/toml | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/walker | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/xdg | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/yaml | dependency | updated | ^0.27.0 | ^0.28.0 |
| @okfit/core | dependency | updated | 0.12.0 | 0.12.1 |
| @okfit/engine | dependency | updated | 0.19.0 | 0.19.1 |
| @okfit/profiles | dependency | updated | 0.14.0 | 0.14.1 |
| effect | dependency | updated | ~4.1.1 | ~4.1.2 |
| @effected/kit | dependency | added | — | ^0.12.0 |

[#357][#357]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#357]: https://github.com/spencerbeggs/okfit/pull/357

## 0.6.1

### Bug Fixes

- Mark verified on a concept whose content cannot be hashed (a frontmatter value holding an unpaired surrogate) now fails with a message naming the field, and the code action is omitted, instead of crashing the request. [#354][#354]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.7 | ~4.1.1 |
| @effected/config-file | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/engine | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/git | dependency | updated | ^0.27.0 | ^0.29.0 |
| @effected/glob | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/jsonc | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/lsp | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/markdown | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/schemastore | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/source | dependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/toml | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/walker | dependency | updated | ^0.22.0 | ^0.24.0 |
| @effected/xdg | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/yaml | dependency | updated | ^0.26.0 | ^0.27.0 |
| @okfit/core | dependency | updated | 0.11.8 | 0.12.0 |
| @okfit/engine | dependency | updated | 0.18.2 | 0.19.0 |
| @okfit/profiles | dependency | updated | 0.13.0 | 0.14.0 |
| effect | dependency | updated | ^4.0.7 | ~4.1.1 |

[#354][#354]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#354]: https://github.com/spencerbeggs/okfit/pull/354

## 0.6.0

### Breaking Changes

- `uriToPath` and `pathToUri` are no longer exported from `@okfit/lsp`. They were conversion helpers internal to the server; the server itself is unaffected. If you imported them, use `LspUri.toPath` and `LspUri.fromPath` from `@effected/lsp`, which the server now uses itself.

### Bug Fixes

- `file:` URIs the server sends on Windows now use a lowercase drive letter and a literal colon (`file:///c:/...`). On every platform, characters outside RFC 3986's unreserved set (such as `@`, `+`, `(`, `'`) are now percent-encoded in the `uri` and `rootUri` the server sends. A client that compares them as strings should normalize both sides first, as the okfit extension does.
- Hover resolves the correct line in documents that use bare CR line endings. [#339][#339]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.6 | ^4.0.7 |
| @effected/config-file | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/engine | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/git | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/glob | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/jsonc | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/lsp | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/markdown | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/schemastore | dependency | updated | ^0.26.3 | ^0.27.0 |
| @effected/toml | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/walker | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/xdg | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/yaml | dependency | updated | ^0.25.1 | ^0.26.0 |
| @okfit/core | dependency | updated | 0.11.7 | 0.11.8 |
| @okfit/engine | dependency | updated | 0.18.1 | 0.18.2 |
| @okfit/profiles | dependency | updated | 0.12.0 | 0.13.0 |
| effect | dependency | updated | ^4.0.6 | ^4.0.7 |
| @effected/source | dependency | added | — | ^0.1.0 |

[#339][#339]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#339]: https://github.com/spencerbeggs/okfit/pull/339

## 0.5.9

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/engine | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/git | dependency | updated | ^0.25.1 | ^0.26.0 |
| @effected/glob | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/jsonc | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/schemastore | dependency | updated | ^0.26.2 | ^0.26.3 |
| @effected/walker | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/xdg | dependency | updated | ^0.15.1 | ^0.16.0 |
| @okfit/core | dependency | updated | 0.11.6 | 0.11.7 |
| @okfit/engine | dependency | updated | 0.18.0 | 0.18.1 |
| @okfit/profiles | dependency | updated | 0.11.0 | 0.12.0 |

[#334][#334]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#334]: https://github.com/spencerbeggs/okfit/pull/334

## 0.5.8

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/git | dependency | updated | ^0.25.0 | ^0.25.1 |
| @effected/walker | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/xdg | dependency | updated | ^0.15.0 | ^0.15.1 |
| @okfit/engine | dependency | updated | 0.17.0 | 0.18.0 |

[#322][#322]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#322]: https://github.com/spencerbeggs/okfit/pull/322

## 0.5.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/schemastore | dependency | updated | ^0.26.1 | ^0.26.2 |
| @effected/walker | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/xdg | dependency | updated | ^0.14.1 | ^0.15.0 |
| @effected/yaml | dependency | updated | ^0.25.0 | ^0.25.1 |
| @okfit/core | dependency | updated | 0.11.5 | 0.11.6 |
| @okfit/engine | dependency | updated | 0.16.5 | 0.17.0 |
| @okfit/profiles | dependency | updated | 0.10.6 | 0.11.0 |

[#320][#320]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#320]: https://github.com/spencerbeggs/okfit/pull/320

## 0.5.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.18.0 | ^0.19.1 |
| @effected/git | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/jsonc | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.20.0 | ^0.22.0 |
| @effected/schemastore | dependency | updated | ^0.25.0 | ^0.26.1 |
| @effected/toml | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/xdg | dependency | updated | ^0.13.0 | ^0.14.1 |
| @effected/yaml | dependency | updated | ^0.23.0 | ^0.25.0 |
| @okfit/core | dependency | updated | 0.11.4 | 0.11.5 |
| @okfit/engine | dependency | updated | 0.16.4 | 0.16.5 |
| @okfit/profiles | dependency | updated | 0.10.5 | 0.10.6 |
| vscode-languageserver | dependency | updated | ^10.1.2 | ^11.0.0 |

[#316][#316]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#316]: https://github.com/spencerbeggs/okfit/pull/316

## 0.5.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.5 | ^4.0.6 |
| @effected/config-file | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/engine | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/git | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/glob | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/jsonc | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/lsp | dependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/markdown | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/schemastore | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/toml | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/walker | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/xdg | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/yaml | dependency | updated | ^0.22.0 | ^0.23.0 |
| @okfit/core | dependency | updated | 0.11.3 | 0.11.4 |
| @okfit/engine | dependency | updated | 0.16.3 | 0.16.4 |
| @okfit/profiles | dependency | updated | 0.10.4 | 0.10.5 |
| effect | dependency | updated | ^4.0.5 | ^4.0.6 |

[#310][#310]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#310]: https://github.com/spencerbeggs/okfit/pull/310

## 0.5.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/markdown | dependency | updated | ^0.18.0 | ^0.19.0 |
| @okfit/core | dependency | updated | 0.11.2 | 0.11.3 |
| @okfit/engine | dependency | updated | 0.16.2 | 0.16.3 |
| @okfit/profiles | dependency | updated | 0.10.3 | 0.10.4 |

[#303][#303]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#303]: https://github.com/spencerbeggs/okfit/pull/303

## 0.5.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.4 | ^4.0.5 |
| @effected/config-file | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/engine | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/git | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/glob | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/jsonc | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/lsp | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/markdown | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/schemastore | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/toml | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/walker | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/xdg | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/yaml | dependency | updated | ^0.21.0 | ^0.22.0 |
| @okfit/core | dependency | updated | 0.11.1 | 0.11.2 |
| @okfit/engine | dependency | updated | 0.16.1 | 0.16.2 |
| @okfit/profiles | dependency | updated | 0.10.2 | 0.10.3 |
| effect | dependency | updated | ^4.0.4 | ^4.0.5 |

[#300][#300]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#300]: https://github.com/spencerbeggs/okfit/pull/300

## 0.5.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.3 | ^4.0.4 |
| @effected/config-file | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/engine | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/git | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/glob | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/jsonc | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/lsp | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/markdown | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/schemastore | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/toml | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/walker | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/xdg | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/yaml | dependency | updated | ^0.20.0 | ^0.21.0 |
| @okfit/core | dependency | updated | 0.11.0 | 0.11.1 |
| @okfit/engine | dependency | updated | 0.16.0 | 0.16.1 |
| @okfit/profiles | dependency | updated | 0.10.1 | 0.10.2 |
| effect | dependency | updated | ^4.0.3 | ^4.0.4 |

[#292][#292]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#292]: https://github.com/spencerbeggs/okfit/pull/292

## 0.5.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node-shared | dependency | removed | 4.0.2 | — |
| @okfit/core | dependency | updated | 0.10.0 | 0.11.0 |
| @okfit/engine | dependency | updated | 0.15.0 | 0.16.0 |
| @okfit/profiles | dependency | updated | 0.10.0 | 0.10.1 |

[#284][#284]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#284]: https://github.com/spencerbeggs/okfit/pull/284

## 0.5.0

### Breaking Changes

- `registerCodeActions`, `registerCommands` and `verifiedTextEdits` now require `Crypto.Crypto` in their context, to compute the content digest a verification binds. Provide a crypto layer (for example `NodeServices.layer` from `@effect/platform-node`) where these are run.
- `EditTarget` gains a required `binding` field: the recorded `integrity.verified` `{ by, content }`, or `undefined` when the concept carries none. Code building an `EditTarget` by hand must supply it.
- The public `EditTarget` loses `verifiedBy`; it now carries `verified: { by, at }[]`.
- `EditTarget.binding` gains a required `at`.
- The lsp `ConceptSummary` gains required `tier` and `integrity` fields.

### Features

- Hover shows an integrity line when hovering a link to a concept
- Inlay hints append `  · drifted ` to a verified concept whose content changed
- The `okfit/concepts` request returns each concept's `tier` and `integrity`
- A preferred `Re-verify as <actor>` quick fix is offered on drifted concepts
- Mark verified and Re-verify are not offered to a human outside a non-empty \[actors\].humans [#281][#281]
- The verify code action and commands write the `integrity.verified` binding beside the new `verified` entry, and offer a verify action again when a concept's binding has drifted [#278][#278]

### Bug Fixes

- The already-verified check now agrees with the CLI, treating a superseded entry as not verified
- A `verified` value written as a bare mapping is accepted [#280][#280]
- Mark verified and Re-verify are not offered to a human outside a non-empty \[actors\].humans [#281][#281]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.2 | 4.0.2 |
| @effect/platform-node-shared | dependency | updated | 4.0.2 | ^4.0.3 |
| @effected/config-file | dependency | updated | ^0.14.3 | ^0.14.3 |
| @effected/engine | dependency | updated | ^0.4.1 | ^0.4.1 |
| @effected/git | dependency | updated | ^0.20.1 | ^0.20.1 |
| @effected/glob | dependency | updated | ^0.10.1 | ^0.10.1 |
| @effected/jsonc | dependency | updated | ^0.15.2 | ^0.15.2 |
| @effected/lsp | dependency | updated | ^0.1.2 | ^0.1.2 |
| @effected/markdown | dependency | updated | ^0.15.2 | ^0.15.2 |
| @effected/schemastore | dependency | updated | ^0.21.5 | ^0.21.5 |
| @effected/toml | dependency | updated | ^0.11.2 | ^0.11.2 |
| @effected/walker | dependency | updated | ^0.15.1 | ^0.15.1 |
| @effected/xdg | dependency | updated | ^0.9.1 | ^0.9.1 |
| @effected/yaml | dependency | updated | ^0.19.2 | ^0.19.2 |
| @okfit/core | dependency | updated | 0.9.2 | 0.10.0 |
| @okfit/engine | dependency | updated | 0.14.1 | 0.15.0 |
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

## 0.4.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/lsp | dependency | updated | ^0.1.0 | ^0.1.1 |
| @effected/schemastore | dependency | updated | ^0.21.3 | ^0.21.4 |
| @okfit/engine | dependency | updated | 0.14.0 | 0.14.1 |

[#273][#273]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#273]: https://github.com/spencerbeggs/okfit/pull/273

## 0.4.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.9.1 | 0.9.2 |
| @okfit/engine | dependency | updated | 0.13.2 | 0.14.0 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.9.0 |

## 0.4.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.21.2 | ^0.21.3 |
| @okfit/engine | dependency | updated | 0.13.1 | 0.13.2 |

[#263][#263]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#263]: https://github.com/spencerbeggs/okfit/pull/263

## 0.4.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.1 | ^4.0.2 |
| @effected/schemastore | dependency | updated | ^0.21.1 | ^0.21.2 |
| @okfit/engine | dependency | updated | 0.13.0 | 0.13.1 |
| effect | dependency | updated | ^4.0.1 | ^4.0.2 |
| vscode-languageserver | dependency | updated | ^10.1.1 | ^10.1.2 |

[#261][#261]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#261]: https://github.com/spencerbeggs/okfit/pull/261

## 0.4.0

### Features

- Add a "Mark verified by <actor> and set status: stable" code action on draft concepts. It records your verification and promotes the concept to stable in a single edit.
- Add the `okfit.lsp.verifyAndMarkStable` command, which takes the concept `uri` as its one argument. The new command id is included in `OKFIT_COMMANDS`.
- Add a `NotADraft` tag to `EditFailure`, returned when the combined action targets a concept whose status is not draft. [#250][#250]

### Bug Fixes

- Report a launch failure on stderr. Launched without `HOME`, `okfit-lsp` wrote its `XdgEnvError` report to stdout, the JSON-RPC wire, where a client read it as a corrupt frame; it now exits `1` with the report on stderr and stdout empty, through `LspStdio.launch`.
- Install the crash guards through `ProcessGuard.run` from `@effected/engine/guard` with an `exitBeforeConnect` policy, as `okfit-mcp` does: a stray exception before the server is serving exits `1`, and one after it is logged to stderr while the server keeps answering. Reports now read `okfit-lsp: uncaughtException (<origin>): ...` and `okfit-lsp: unhandledRejection: ...`.
- Launch through `LspStdio.launch` and `LspStdio.teardown` from `@effected/lsp` (new runtime dependency) instead of hand-written `runMain` options: the exit code mapping and the explicit exit on `exit` are the kit's, and behaviour is unchanged.

### Tests

- The suite pins both halves of the crash policy and the stderr-only launch failure against the built bin, driven through `LspProcess` from `@effected/lsp/testing`. [#251][#251]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.0 | ^4.0.1 |
| @effected/config-file | dependency | updated | ^0.14.0 | ^0.14.2 |
| @effected/jsonc | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/markdown | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/schemastore | dependency | updated | ^0.20.0 | ^0.21.1 |
| @effected/toml | dependency | updated | ^0.11.0 | ^0.11.1 |
| @effected/yaml | dependency | updated | ^0.19.0 | ^0.19.1 |
| @okfit/core | dependency | updated | 0.9.0 | 0.9.1 |
| @okfit/engine | dependency | updated | 0.12.0 | 0.13.0 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.9.0 |
| effect | dependency | updated | ^4.0.0 | ^4.0.1 |
| @effected/engine | dependency | added | — | ^0.4.0 |
| @effected/lsp | dependency | added | — | ^0.1.0 |

[#251][#251]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#250]: https://github.com/spencerbeggs/okfit/pull/250

[#251]: https://github.com/spencerbeggs/okfit/pull/251

## 0.3.8

### Features

- The language server now reports the docs-surface diagnostics `publication-drift`, `publication-orphan`, and `surface-unmatched`, picked up from `@okfit/engine`'s validate. [#247][#247]

### Bug Fixes

- `okfit-lsp` no longer crashes with `process.stdin.unref is not a function` when started with stdin from a file or `/dev/null` instead of a pipe. [#247][#247]
- The language server no longer offers the "Mark verified" code action on a deprecated concept, and `okfit.lsp.markVerified` now refuses one, matching `okfit verify --batch`. [#247][#247]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.5 | 0.9.0 |
| @okfit/engine | dependency | updated | 0.11.1 | 0.12.0 |
| @okfit/profiles | dependency | updated | 0.8.3 | 0.9.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#247]: https://github.com/spencerbeggs/okfit/pull/247

## 0.3.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.18.0 | ^0.20.0 |
| @okfit/core | dependency | updated | 0.8.4 | 0.8.5 |
| @okfit/engine | dependency | updated | 0.11.0 | 0.11.1 |
| @okfit/profiles | dependency | updated | 0.8.3 | 0.8.3 |

[#235][#235]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#235]: https://github.com/spencerbeggs/okfit/pull/235

## 0.3.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.118 | ^4.0.0 |
| @effected/config-file | dependency | updated | ^0.13.1 | ^0.14.0 |
| @effected/git | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/glob | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/jsonc | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/markdown | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/schemastore | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/toml | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/walker | dependency | updated | ^0.14.1 | ^0.15.0 |
| @effected/xdg | dependency | updated | ^0.8.2 | ^0.9.0 |
| @effected/yaml | dependency | updated | ^0.18.0 | ^0.19.0 |
| @okfit/core | dependency | updated | 0.8.3 | 0.8.4 |
| @okfit/engine | dependency | updated | 0.10.0 | 0.11.0 |
| @okfit/profiles | dependency | updated | 0.8.2 | 0.8.3 |
| effect | dependency | updated | 4.0.0-rc.118 | ^4.0.0 |

[#225][#225]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#225]: https://github.com/spencerbeggs/okfit/pull/225

## 0.3.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.9.4 | 0.10.0 |

## 0.3.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/xdg | dependency | updated | ^0.8.1 | ^0.8.2 |
| @okfit/engine | dependency | updated | 0.9.3 | 0.9.4 |

[#209][#209]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#209]: https://github.com/spencerbeggs/okfit/pull/209

## 0.3.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.13.0 | ^0.13.1 |
| @effected/git | dependency | updated | ^0.18.1 | ^0.19.0 |
| @effected/walker | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/xdg | dependency | updated | ^0.8.0 | ^0.8.1 |
| @okfit/core | dependency | updated | 0.8.2 | 0.8.3 |
| @okfit/engine | dependency | updated | 0.9.2 | 0.9.3 |
| @okfit/profiles | dependency | updated | 0.8.1 | 0.8.2 |

[#203][#203]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#203]: https://github.com/spencerbeggs/okfit/pull/203

## 0.3.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.16.0 | ^0.17.0 |
| @okfit/core | dependency | updated | 0.8.1 | 0.8.2 |
| @okfit/engine | dependency | updated | 0.9.1 | 0.9.2 |
| @okfit/profiles | dependency | updated | 0.8.1 | 0.8.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.3.1

### Bug Fixes

- Declared the `@effected/*` peers that `@okfit/core` and `@okfit/profiles` require, so installs no longer satisfy them from whatever version sits at the consumer root [#196][#196]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/git | dependency | updated | ^0.17.0 | ^0.18.1 |
| @effected/markdown | dependency | updated | ^0.12.1 | ^0.14.0 |
| @effected/xdg | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/yaml | dependency | updated | ^0.17.0 | ^0.18.0 |
| @okfit/core | dependency | updated | 0.8.0 | 0.8.1 |
| @okfit/engine | dependency | updated | 0.9.0 | 0.9.1 |
| @okfit/profiles | dependency | updated | 0.8.0 | 0.8.1 |
| effect | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/config-file | dependency | added | — | ^0.13.0 |
| @effected/glob | dependency | added | — | ^0.9.0 |
| @effected/jsonc | dependency | added | — | ^0.14.0 |
| @effected/schemastore | dependency | added | — | ^0.16.0 |
| @effected/toml | dependency | added | — | ^0.10.0 |
| @effected/walker | dependency | added | — | ^0.13.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#196]: https://github.com/spencerbeggs/okfit/pull/196

## 0.3.0

### Features

- `okfit/concepts` request — answers with every discovered bundle's concepts for an editor's concept explorer: `{ id, uri, title, type, status, stale }` per concept, grouped under `{ root, rootUri, profile, concepts }` per bundle, from each live session's last-loaded snapshot; the request warms up every workspace folder that has never been resolved on demand, so a client asking before any document is open still gets a populated result -- warm-up now runs at most once per bundle root per session: a root whose bundle still fails to load after its first warm-up is not re-scheduled by a later request, only by a rebuild (a config-change rebuild, or its last workspace folder going away and a new one arriving), which gives it a fresh attempt
- `okfit/bundleChanged` notification — sent after a bundle root's diagnostics are republished (`reason: "revalidated"`) and after its session is dropped (`reason: "dropped"`), so a client knows when to re-fetch `okfit/concepts`
- `initialize`'s result now advertises `experimental: { okfitConcepts: true }` so a client can feature-detect both extensions
- `textDocument/codeAction` — `Set status: <status>` actions (one per status the concept's frontmatter does not already name, all three when it names none) and a `Mark verified by <actor>` action when a human actor resolves, offered when the request range touches the frontmatter or `context.only` asks for them; a `status-missing` diagnostic adds `Set status: draft` (preferred) and `Set status: stable` quick fixes
- Every edit a code action or command produces is computed against the document's current editor text; a command's edit is also sent as a versioned `documentChanges` entry, so the editor refuses it once the buffer has moved on -- a code action's edit carries no version (the client drops it), and stays safe only because it is recomputed from the current buffer on each request
- `workspace/executeCommand` — `okfit.lsp.setStatus [uri, status]`, `okfit.lsp.markVerified [uri]` (edits sent to the client through `workspace/applyEdit`, never written to disk), and `okfit.lsp.revalidate [rootUri?]` for an on-demand `full` revalidate
- `textDocument/inlayHint` — a trust/staleness hint after `status:` (or `type:` when `status` is absent) and a `generated.at` age hint, both from the last-loaded snapshot
- `initialize`'s result now also advertises `codeActionProvider`, `executeCommandProvider` and `inlayHintProvider`, naming the command ids and code action kinds in `features/names.ts`'s `OKFIT_COMMANDS`/`OKFIT_CODE_ACTION_KINDS` [#181][#181]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.8.0 | 0.9.0 |
| @effected/markdown | dependency | added | — | ^0.12.1 |
| @effected/yaml | dependency | added | — | ^0.17.0 |

[#181][#181]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#181]: https://github.com/spencerbeggs/okfit/pull/181

## 0.2.0

### Features

#### Document links, definition, references, hover and workspace symbols

- The language server now answers five more LSP requests over a workspace folder's last-loaded bundle:

- `textDocument/documentLink`, `textDocument/definition` and `textDocument/references` — navigate between a concept's body links and frontmatter path fields and the concepts they point at.

- `textDocument/hover` — a link or frontmatter path field under the cursor renders its target concept's title, type, status, trust tier and staleness; a `type:` value renders that type's description and guidance; a top-level frontmatter key renders its field description, all sourced from the bundle's config vocabulary.

- `workspace/symbol` — a case-insensitive substring match over every live session's concepts by id and title (an empty query matches everything), capped at 200 results.

#### Config changes reload a bundle root instead of requiring a restart

- The session registry now keys sessions by resolved bundle root rather than by workspace folder: two folders that resolve to the same bundle root share one session, reference-counted across the folders attached to it. Editing a config file now reloads that root's session in place, once, however many folders share it — rebuilding it, retrying a config that previously failed to load, and clearing whatever was published for the old session before the new one starts publishing. Previously a config change needed a server restart to take effect.

#### Diagnostics are cleared when a session is dropped

- Removing a workspace folder, or otherwise dropping its bundle root's session, now clears any diagnostics the server had published for it, instead of leaving stale diagnostics behind in the editor — but only once the last folder attached to that root goes; removing one of two folders that share a root leaves the other's session and diagnostics untouched.

#### Debounce now has a maximum wait

- The revalidate debounce that coalesces bursts of edits behind a fixed delay now also has a `maxWait` ceiling: a steady stream of edits that never lets the debounce quiet down still triggers a revalidate once `maxWait` has elapsed since the burst started, instead of being deferred indefinitely. [#179][#179]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.4 | 0.8.0 |
| @okfit/engine | dependency | updated | 0.7.5 | 0.8.0 |
| @okfit/profiles | dependency | updated | 0.7.5 | 0.8.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#179]: https://github.com/spencerbeggs/okfit/pull/179

## 0.1.0

### Features

#### Initial release

- `@okfit/lsp` is a Language Server Protocol server for okfit: it speaks
  LSP over stdio and publishes an Open Knowledge Format bundle's `okfit validate` diagnostics into any LSP client, Claude Code included. It
  discovers a bundle per workspace folder the same way the CLI and MCP
  server do, and writes nothing to the bundle, ever.

- `okfit-lsp` bin, run directly as `okfit-lsp --stdio` (`--stdio` is
  accepted and silently ignored — streams are always stdin/stdout;
  `--node-ipc`, `--socket`, and `--pipe` are not supported)

- `didOpen`/`didSave` trigger a full revalidate; `didChange`/`didClose`
  trigger a cheaper edit-tier revalidate; a watched-file change triggers a
  full revalidate on every live session

- Exactly one `textDocument/publishDiagnostics` per file whose diagnostic
  set changed; a bundle-level diagnostic publishes against the bundle
  root's `index.md`

- This first release is diagnostics-only: no hover, navigation, or code
  actions yet

- Most users install `@okfit/plugin` instead, which pulls this package in
  automatically and launches it through the Claude Code plugin's
  `lspServers.okfit` entry. [#176][#176]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#176]: https://github.com/spencerbeggs/okfit/pull/176
