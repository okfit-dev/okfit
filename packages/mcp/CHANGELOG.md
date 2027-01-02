# @okfit/mcp

## 0.28.0

### Features

- `okfit context` and the MCP tool `describe_vocabulary` say what each plugin is for. Each entry of `plugins` has a new `description`, the plugin's own, and `null` when it gives none or did not load.

### Bug Fixes

- A bare `[bundle] profile` that one of the project's plugins has is now reported once, by the finding that says how to write it (`"house/notes"` for `"notes"`). The `unknown profile` warning on stderr no longer appears beside it. [#868][#868]
- A mistake under `[plugins]` in a user-level or system config, such as a name with a space in it, no longer stops okfit in every project on the machine. Only a project's config declares plugins, so okfit does not read that table and reports it once as ignored (`config-misplaced-key`). Any other mistake in such a file still fails the run.
- A long error from a plugin keeps its start and its end and loses its middle. It lost its end before, where the cause often stands.
- A plugin with many problems has as many of them named in full as fit, and the rest counted (`and 14 more`). [#869][#869]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.40.0 | 0.41.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#868]: https://github.com/okfit-dev/okfit/pull/868

[#869]: https://github.com/okfit-dev/okfit/pull/869

## 0.27.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.39.3 | 0.40.0 |

## 0.27.0

### Breaking Changes

- `describe_vocabulary` answers in brief. `types` lists each type's name, description, required keys, `require_verified` and `origin`. `types: ["Decision"]` adds `type_details`, the full entry of each type it names. `codes`, `checks`, `docs_presets` and `markdown_rules` are in the answer only when `include` names them.

### Bug Fixes

- `describe_vocabulary` no longer returns more than Claude Code accepts. On the `software-project` profile the answer was about 105,000 characters, so Claude Code saved it to a file and an agent wrote its page without reading it. [#860][#860]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#860]: https://github.com/okfit-dev/okfit/pull/860

## 0.26.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.28.0 | 0.28.1 |
| @okfit/engine | dependency | updated | 0.39.2 | 0.39.3 |
| @okfit/profiles | dependency | updated | 0.23.2 | 0.24.0 |

## 0.26.0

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

## 0.25.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.39.0 | 0.39.1 |

## 0.25.1

### Bug Fixes

- `sparse` in `[checkouts.<name>]` is a known key, and `bundles = [...]` no longer hides bundles that are in a subfolder of the mounted repository. [#848][#848]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.26.0 | 0.27.0 |
| @okfit/engine | dependency | updated | 0.38.0 | 0.39.0 |
| @okfit/profiles | dependency | updated | 0.23.0 | 0.23.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#848]: https://github.com/okfit-dev/okfit/pull/848

## 0.25.0

### Breaking Changes

#### A `[styles]` table in a config is not read

- `validate_bundle` reports it as `config-unknown-key`.

- **Migration:** put your rules in a plugin whose style extends `okfit/plain`, declare it in `[plugins.<name>]`, and write `style = "<plugin>/<style>"` under `[bundle]`.

### Features

#### `find_style_rules`

- A new read-only tool says what a bundle's writing rules say. With `word` it gives the rules that know a word or a phrase, with `name` one rule, group or style, and with neither the whole style. An agent can ask before it chooses a word, and after a finding that names a rule.

- A `name` that no rule has answers `ok: false` with `StyleNameError` and the names near it.

- `describe_vocabulary` has `style`, a summary of the style the bundle selects.

#### More findings for a bundle that selects `plain`

- `validate_bundle` reports what the 44 rules of `plain` find: words at `warn`, and long sentences, long paragraphs and "since" after a comma at `info`. [#844][#844]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.25.0 | 0.26.0 |
| @okfit/engine | dependency | updated | 0.37.0 | 0.38.0 |
| @okfit/profiles | dependency | updated | 0.22.0 | 0.23.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.24.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.36.0 | 0.37.0 |
| @okfit/profiles | dependency | updated | 0.21.0 | 0.22.0 |

## 0.24.0

### Breaking Changes

- `ServerLayer` needs a `PluginResolver`. A program that builds the server itself provides `configServicesLayer({ builtins: BUILTIN_PLUGINS })` from `@okfit/engine`, which has it. The `okfit-mcp` program needs no change.

### Bug Fixes

- The MCP server finds a plugin that `okfit plugins install` downloaded. It looked in `node_modules` only, so in a project without a `package.json` it reported the plugin as not installed and answered without its types, tags and profile. The CLI and the editor were not affected. [#838][#838]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#838]: https://github.com/okfit-dev/okfit/pull/838

## 0.23.0

### Breaking Changes

#### `describe_vocabulary` names plugins

- `profile_source` is gone. `profile_plugin` and `profile_description` describe the profile, and `plugins` lists every plugin with its `origin`, `version`, `state` and, when it did not load, the `reason`. Each type and tag has a `plugin`, and its `origin` is `plugin` where it was `profile`.

- **Migration:** read `profile_plugin` and `plugins` where you read `profile_source`.

#### The server runs the plugins a config declares

- There is no permission step any more. In your config, declare what was in `[bundle.profile]` as `[plugins.<name>]`, and rename `[lint.software-project]` to `[lint.okfit]`. Set `load_plugins = false` in your user-level config if no project may run a plugin.

### Features

- `list_bundles` and `okf://bundles` give the `plugins` of each bundle with their `state`.

### Performance

- A reference path in a config that ends in a very long run of slashes no longer holds the server up. [#835][#835]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.24.0 | 0.25.0 |
| @okfit/engine | dependency | updated | 0.35.0 | 0.36.0 |
| @okfit/profiles | dependency | updated | 0.20.0 | 0.21.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835

## 0.22.0

### Features

- Each concept has a `cited` state, `get_concept` names the cited files that changed, and `list_concepts` takes `code_changed`. An agent can tell that it should read the code before it trusts a concept.
- `validate_bundle` reports `resource-changed` and `checkout-unsettled`. [#828][#828]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.47.0 | 0.47.1 |
| @effected/files | dependency | updated | 0.18.0 | 0.18.1 |
| @effected/git | dependency | updated | 0.51.0 | 0.51.1 |
| @effected/glob | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/jsonc | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/kit | dependency | updated | 0.26.0 | 0.26.1 |
| @effected/markdown | dependency | updated | 0.46.0 | 0.46.1 |
| @effected/markdown-lint | dependency | updated | 0.6.0 | 0.6.1 |
| @effected/mcp-kit | dependency | updated | 0.27.0 | 0.27.1 |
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

## 0.21.0

### Features

- `apply_generated_stamps` refreshes the `generated` stamp of the concepts you name, as `okfit sync --only generated` does. It has a dry run, refuses a read-only bundle and a concept with an uncommitted edit, never writes `verified`, and names the verified concepts it changed.
- `describe_vocabulary` lists the Markdown rules that are on, with their settings. [#827][#827]
- `list_bundles` shows the bundle of a mounted code repository, with `code repository` in `read_only_by`, and `reason` for a bundle that is not mounted.
- `validate_bundle` with `all: true` counts the findings of a mounted code repository's bundle in `uncounted`; naming the bundle lists them. The write tools refuse the bundle. [#818][#818]
- okfit reads git in a checkout of `kind = "path"` (the default) the way it reads it in the project's own repository. A working clone with ordinary settings, such as `commit.template` or `core.fsmonitor`, is now checked instead of refused, and no program its git config names is run. `validate_bundle` and `stale_report` then answer for its bundle. [#820][#820]

### Performance

- `okfit-mcp` starts faster: the code it runs on is inside the package. The library entry is unchanged. [#827][#827]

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

## 0.20.0

### Breaking Changes

- The server looks for the project config no higher than the root of the git repository it was started in. A config above the repository is no longer used. [#770][#770]
- The package exports `ServerLayer` with its options, `MCP_VERSION`, `McpToolError`, `Remediation`, and the schemas of what its tools take and answer. The toolkit, the tool handlers, the resources, the concept registry, `SERVER_INSTRUCTIONS` and `toConceptSummary` are internal. [#806][#806]

### Features

- `apply_migration_fixes` refuses a mounted bundle whose own `okfit.toml` says `[bundle] access = "read"`, and its hint says that the fixes belong in the repository that holds it. When that file cannot be read, the hint says to have it repaired.
- `read_only_by` in `list_bundles` and `okf://bundles` also names the project's `[bundles.<name>]` table and, as `okfit.toml`, the bundle's own config. [#790][#790]
- `apply_lint_fixes` writes the safe fixes `okfit lint --fix` makes, in one bundle or, with `outside: true`, in the files `[markdown] files` names. `dry_run: true` answers the plan. It refuses a read-only bundle as data, never writes `verified` or the config, and names the verified concepts it changed. [#806][#806]
- With `@betterleaks/sdk` installed, `validate_bundle` reports secrets in a bundle with `secret-detected`, by rule and place, never the value. Each bundle of the report, and `describe_vocabulary`, say when secrets were not checked and why. [#782][#782]
- The output schemas of `validate_bundle` and `describe_vocabulary` give `source` as a string, not an enum. Its description names the known values, and a client must accept one it does not know.
- An entry of `checks` in `describe_vocabulary` can carry `reason`, which says why the check is `unavailable`. [#766][#766]
- `describe_vocabulary` lists each type's `pending`: the required keys `okfit new` leaves for the author to add by hand.
- `describe_vocabulary` has `profile_source.code_owner_note`. It says when the owner of the working directory was taken to be the user, because the platform reports no user id. It is `null` otherwise. [#811][#811]
- `validate_bundle` reports `software-project/publication-drift` for a page rendered from a concept of another mounted bundle, when that concept's body changed since the page was stamped. [#811][#811]
- Every answer names the root it was read from, so an agent that works in another git worktree sees that an answer is not about its own files. `list_concepts`, `get_concept`, `concept_neighbors`, `lint_text`, `apply_migration_fixes` and a `stale_report` for one bundle carry `project_root` and `bundle_root`, and so does the error for an id that names no concept. A refusal to choose a bundle carries `project_root`. The `okf://index` and `okf://concept/<id>` resources carry both in `_meta`, and the message of a read that fails ends with them.
- The server's instructions are shorter, so a client that cuts them shows more of the rules. [#790][#790]
- `lint_text` also reports `hard-wrapped-paragraph` when the config turns it on. [#790][#790]
- `validate_bundle` reports invisible characters in a Markdown file with `markdown/no-invisible-characters`. [#781][#781]
- `get_concept` and `okf://concept/<id>` replace a secret in the text they return with `<secret masked by okfit>`, so it does not reach an agent's transcript. `get_concept` carries `secrets` (`checked`, `masked`, `reason`), and a resource read adds a note, that say what was masked or why the text was not checked. It needs `@betterleaks/sdk`. [#784][#784]
- `list_bundles` and `okf://bundles` say why a bundle failed to load, in `error` on its row
- `validate_bundle` reports markdownlint findings for the rules a bundle's `[lint.markdown]` turns on, and `describe_vocabulary` lists the check with its codes. [#778][#778]
- `validate_bundle`, `lint_text` and `apply_lint_fixes` run the project's own markdown rules (`[markdown.custom_rules.<id>]`) when the user has allowed their module, and `describe_vocabulary` lists each module with its status. [#806][#806]
- `validate_bundle` reports `config-misplaced-key` for a `[profiles] allow_code = true` in a user-level or system config that a project config overrides, where it said nothing. The setting still grants nothing there: put it in the project's `okfit.toml` or `okfit.local.toml`. [#774][#774]
- `validate_bundle` reports a public file that names a concept of a private bundle with `private-concept-named`, and `list_bundles` gives `private: true` for a bundle the config marks private. [#785][#785]
- `describe_vocabulary` can give `changed-while-loading` as the reason a profile's code is held. [#790][#790]
- `lint_text` judges a Markdown text by the project's markdown rules. An optional `path` or `bundle` picks the rules; no file is read or written. [#789][#789]
- `list_bundles` and `okf://bundles` carry `security`, the object `okfit context --format json` prints: what is checked in the project and what is not. [#790][#790]
- `describe_vocabulary` lists each type's `shape`: the sections a concept body holds, which are required, their order and what each must contain. A type with no shape has `null`. Headings and aliases from a mounted bundle or a profile are one plain line of at most 500 characters. [#785][#785]
- `validate_bundle` leaves out the findings a file suppresses with an `okfit-disable` comment, and reports a comment that suppressed nothing or is not valid. [#780][#780]
- `validate_bundle` reports `style-sentence-length` and `style-avoid` in a bundle that selects a writing style with `[bundle] style`, and `shape-section-words` for a section with fewer words than its shape's `min_words`. [#806][#806]

### Bug Fixes

- The server exits 1 when it can no longer write to stdout. It exited 0 or kept running.
- A line on stdin that is not valid UTF-8 is answered with a `-32700` parse error. It was read with replacement characters and served.
- A request whose `id` is not a string or a safe integer, or that lacks `"jsonrpc": "2.0"`, is answered `-32600`. It was served.
- `validate_bundle` refuses an unreadable local config file as the project's own error, with `describe_vocabulary` as the suggested tool
- `validate_bundle` says which phase failed when a file cannot be read, such as `reading the local config file failed` [#768][#768]
- A refusal of `apply_migration_fixes` no longer names flags of the command line. It says to fix the references first, or to apply every safe fix of the bundle at once. [#806][#806]
- Front matter with misplaced YAML, such as a first line indented further than the lines after it, is reported as `frontmatter-unparseable`. The indented line was dropped without a word before, so an indented `type` was reported as missing [#790][#790]
- `validate_bundle` no longer fails because of a bundle the validated one does not reference [#766][#766]
- Reading a resource whose file is a FIFO, a socket or a device answers with an error that says so. It used to wait for ever. [#789][#789]

### Performance

- `validate_bundle` with a `bundle` named no longer asks git about the whole project. Its findings are unchanged
- `concept_neighbors` reads the references of the concept it was asked about only, not of the whole bundle [#807][#807]

### Refactoring

- `list_bundles` and `okf://bundles` build their rows with the engine's `bundleRows`. The answers are unchanged [#774][#774]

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
| @effected/markdown | dependency | updated | 0.43.0 | 0.46.0 |
| @effected/mcp-kit | dependency | updated | 0.26.0 | 0.27.0 |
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

- Runs on Effect 4.2.2. [#785][#785]
- The repository moved to `okfit-dev/okfit`: the `repository`, `homepage` and `bugs` links in `package.json` now point at the new home [#761][#761]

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

[#784]: https://github.com/okfit-dev/okfit/pull/784

[#785]: https://github.com/okfit-dev/okfit/pull/785

[#789]: https://github.com/okfit-dev/okfit/pull/789

[#790]: https://github.com/okfit-dev/okfit/pull/790

[#806]: https://github.com/okfit-dev/okfit/pull/806

[#807]: https://github.com/okfit-dev/okfit/pull/807

[#811]: https://github.com/okfit-dev/okfit/pull/811

## 0.19.0

### Breaking Changes

#### Renamed lint codes and check id in tool results

- `validate_bundle` and `describe_vocabulary` report `publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` as `software-project/publication-drift` and so on, with no aliases, and the check id `publications` is now `software-project/publications` in `checks`. A client that matches on a code or a check id must use the new ones.

- These findings now carry `"source": "profile"` instead of `"core.lint"`. In the `summary` of `validate_bundle`, an error among them counts in `profile_errors` instead of `lint_errors`, and a profile's warnings and info count in `lint_warnings` and `lint_info`.

- **Migration:** a `[lint] publication_drift` or `publication_orphan` key in the project's config is ignored and shows up as a `config-unknown-key` warning that names the new home; move the setting to `[lint.software-project]`.

#### `docs_presets[].surfaces[].frontmatter` is a record of strings

- A docs preset surface's `frontmatter` in `describe_vocabulary` was a fixed set of Surface keys (`type`, `status`, `title`, `kind`, `audience` and so on). It is now an object of string values keyed by whatever the profile's manifest declares, because a profile that is not built in may carry keys of its own.

- **Migration:** a client that read the fixed keys must read them by name from the record.

#### Profile code is held until you grant it

- A profile named by `path` or `package` runs its code only with `[profiles] allow_code = true` in the project's config and a grant made with `okfit trust` (or `OKFIT_TRUSTED_ROOTS` in the server's environment). Until then its checks are listed with status `profile-code-disallowed` or `checkout-untrusted`, its code never runs, and a `profile-code-skipped` finding says why. The server cannot grant.

- **Migration:** run `okfit trust` in the repository, or set `OKFIT_TRUSTED_ROOTS` for the server, to run the code of a profile you have reviewed.

### Features

- `describe_vocabulary` returns `profile_source`: the profile's origin (`builtin`, `path` or `package`), version, contract, code state, `held` (`reason` and the `remedy` command) and `grant` (`state`, `at`, `digest_matches`).
- `describe_vocabulary` returns `codes`: every code the profile declares with its default and its severity under the config, and core's lint codes with owner `core`.
- Each type in `describe_vocabulary` carries `origin` and `scaffold` (the file pattern and the options `okfit new` takes), and each tag carries `origin`. A profile's own words in these fields come back as one plain line.
- `config_states` lists a profile that was refused with tier `profile`, its manifest path and the reason. [#691][#691]

### Bug Fixes

- `validate_bundle` reports a check that failed the same way for many documents once, on the first, with `(and N more documents)`.
- The `diagnostics` array of `validate_bundle` is shorter for such a failure: the folded entry's `message` ends `(and N more documents)`, and the summary counts follow the folded list.
- The `describe_vocabulary` description says what `checks` (each check's severity and status, never when it last ran) and `config_states` (each config file: committed, or rejected with its reason) hold. [#687][#687]
- `list_concepts` refuses a `type` or `tags` request that two declared names clean to, instead of silently using the first. The refusal shows every character the cleaning removes (a tab, a line break and a direction mark included) as a `<U+XXXX>` marker, lists up to five names and counts the rest, and says whose config declares them. A declared name that is exactly the request still wins.
- The refusal for a type or tag that no config declares names the mounted bundle's config when the bundle is a mounted one.
- A concept's `type` and `tags` in summaries and in `get_concept` lose line breaks, control characters, bidi controls and TAG characters, so an agent can pass back what it read. A tag that two written tags clean to, or that is written twice, is listed once. [#684][#684]
- The concept and index resources are read through core's confined read, which on Linux now also refuses a file whose real location is outside the bundle, so a directory swapped for a link above the file during a read cannot redirect it. Where the platform does not report an open file's real path (macOS, Windows), that race can still win. [#689][#689]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.42.0 | 0.43.2 |
| @effected/git | dependency | updated | 0.48.0 | 0.49.4 |
| @effected/glob | dependency | updated | 0.27.0 | 0.27.1 |
| @effected/kit | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/markdown | dependency | updated | 0.41.0 | 0.43.0 |
| @effected/mcp-kit | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/schemastore | dependency | updated | 0.37.4 | 0.38.2 |
| @effected/walker | dependency | updated | 0.38.0 | 0.38.1 |
| @effected/xdg | dependency | updated | 0.35.0 | 0.36.2 |
| @effected/yaml | dependency | updated | 0.34.1 | 0.34.2 |
| @okfit/core | dependency | updated | 0.20.0 | 0.21.0 |
| @okfit/engine | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/profiles | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/files | dependency | added | — | 0.15.1 |

[#684][#684]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#684]: https://github.com/spencerbeggs/okfit/pull/684

[#687]: https://github.com/spencerbeggs/okfit/pull/687

[#689]: https://github.com/spencerbeggs/okfit/pull/689

[#691]: https://github.com/spencerbeggs/okfit/pull/691

## 0.18.0

### Features

- `validate_bundle` takes an optional `refresh` boolean, passed to the engine as a refresh request: every check that reads outside the bundle's own files runs again. The server keeps no result between calls, so each such check already runs on every call and the flag only records that it was asked for.
- `describe_vocabulary` returns `checks`, the checks the bundle's profile runs, each with its `id`, `source`, `scope`, `codes`, `kind`, `severity`, `status` and `requires`, and `config_states`, each config file the call read as `committed` or `rejected`. A malformed config still fails the call, so today every state is `committed`. [#659][#659]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/git | dependency | updated | 0.46.0 | 0.48.0 |
| @effected/glob | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.22.0 | 0.24.0 |
| @effected/markdown | dependency | updated | 0.39.0 | 0.41.0 |
| @effected/mcp-kit | dependency | updated | 0.23.1 | 0.25.0 |
| @effected/walker | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/xdg | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/yaml | dependency | updated | 0.34.0 | 0.34.1 |
| @okfit/core | dependency | updated | 0.19.7 | 0.20.0 |
| @okfit/engine | dependency | updated | 0.30.2 | 0.31.0 |
| @okfit/profiles | dependency | updated | 0.16.13 | 0.17.0 |

[#671][#671]

### Maintenance

- Failure messages keep what git printed on `@effected/git` 0.47, which no longer puts git's stderr on an error's `message`. A mount, settle or submit failure, a project-root git error, the JSON error envelope and the CLI, MCP and LSP failure lines read the error's output where the kit now offers it, so they say what they said before, scrubbed as before. [#671][#671]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#659]: https://github.com/spencerbeggs/okfit/pull/659

[#671]: https://github.com/spencerbeggs/okfit/pull/671

## 0.17.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.45.0 | 0.46.0 |
| @effected/markdown | dependency | updated | 0.38.0 | 0.39.0 |
| @effected/mcp-kit | dependency | updated | 0.23.0 | 0.23.1 |
| @okfit/core | dependency | updated | 0.19.6 | 0.19.7 |
| @okfit/engine | dependency | updated | 0.30.1 | 0.30.2 |
| @okfit/profiles | dependency | updated | 0.16.12 | 0.16.13 |

[#652][#652]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#652]: https://github.com/spencerbeggs/okfit/pull/652

## 0.17.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/git | dependency | updated | 0.44.0 | 0.45.0 |
| @effected/glob | dependency | updated | 0.25.0 | 0.26.0 |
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

## 0.17.0

### Features

#### Export traces, metrics and logs over OTLP

- `okfit-mcp` exports its traces, metrics and logs over OTLP when the standard OpenTelemetry environment variables ask for it. There is no okfit config key and no flag.

- Set an endpoint, `OTEL_EXPORTER_OTLP_ENDPOINT` or a per-signal one such as `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, and name the exporter for each signal you want, for example `OTEL_TRACES_EXPORTER=otlp`. An endpoint alone exports nothing.

- `OTEL_EXPORTER_OTLP_HEADERS` carries a collector's key. `OTEL_SDK_DISABLED=true` turns export off.

- The service name is `okfit-mcp` and the service version is the server's own version.

- Spans are delivered when the client closes stdin and on `SIGTERM`. A server that exits through its crash guard delivers only what ended before it connected. A crash once the server is serving is logged, not flushed.

- `OKFIT_TRACE_LEVEL` sets the trace level: `error` exports no spans, and an unrecognised value warns once on stderr and does not stop the server.

#### What does not change

- With no endpoint set, stdout, stderr and exit codes are as before and the exporter is never loaded.
- Stdout stays the JSON-RPC wire. With a collector that is down, stdout and the exit code are unchanged, and the exporter may log a line of its own on stderr.
- A variable the exporter cannot read, such as an endpoint that is not a URL, turns telemetry off and the server serves normally. stderr gets one line that names the variable and never its value, for example `okfit: telemetry is off: OTEL_BSP_SCHEDULE_DELAY is not valid`, or `okfit: telemetry is off: the exporter could not start` when no variable is at fault. All three signals are off then.

#### What the export carries

- A span that fails exports the error's tag in its status and in an `exception` event, with no message, no cause chain and no stack frames, so a config file path or an install location in an error message does not leave the machine. The kit's `TelemetryRedaction.layer` does this around the exporter, and the program's own stderr is unchanged. A log line's own text is not rewritten: with `OTEL_LOGS_EXPORTER=otlp`, okfit's own log lines are exported, and some of them name paths. Read this before pointing okfit at a collector you do not own.

- okfit's own spans are named `Module.operation`. Their attributes hold counts, ids and the bundle name, and on a run that succeeds no document text and no project path appears on okfit's own spans or core's request spans. A tool call's request span carries the protocol, transport, method, tool name and request id, and no arguments or results. Spans the kit's libraries emit are named `effected.*`, are not okfit's, and record no filesystem location: the git spans can carry a ref and a repository-relative file path.

- Individual span names and attributes are not a contract and may change between releases. [#618][#618]

### Bug Fixes

- `validate_bundle` with a `bundle` no longer fails on a bundle that declares no references because another present bundle of the set cannot be loaded. The call loads the set only when a bundle it validates declares a reference.
- When the folder's config cannot be read at all, for example permission denied, `validate_bundle` refuses with one line, the config hint and no suggested tool.
- A malformed TOML config's refusal ends the parser message with its code and position, for example `toml parse failed: UnterminatedString at 2:8`. [#638][#638]

### Refactoring

- `validate_bundle` runs on the shared engine, one engine per call, as `okfit validate` does. Its report equals the CLI's for the same tree. A config that does not load still fails the call.
- `validate_bundle` now checks `now` before it reads the folder's config or chooses a bundle, so a call with a malformed `now` is refused for the `now` first. Before, the other fault was reported instead: a config that does not load was refused with the config's message, an unknown, ambiguous or not-present `bundle` was answered with an `ok: false` result, and an absent own bundle was refused with the missing bundle's message. Each of these calls now fails with the refusal for `now`.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/git | dependency | updated | 0.43.0 | 0.44.0 |
| @effected/kit | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/mcp-kit | dependency | updated | 0.22.0 | 0.23.0 |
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

## 0.16.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.2.0 | 4.2.1 |
| @effected/kit | dependency | updated | 0.20.0 | 0.21.0 |
| @effected/mcp-kit | dependency | updated | 0.21.0 | 0.22.0 |
| @okfit/core | dependency | updated | 0.19.3 | 0.19.4 |
| @okfit/engine | dependency | updated | 0.29.0 | 0.29.1 |
| @okfit/profiles | dependency | updated | 0.16.10 | 0.16.10 |
| effect | dependency | updated | 4.2.0 | 4.2.1 |

[#616][#616]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#616]: https://github.com/spencerbeggs/okfit/pull/616

## 0.16.0

### Features

- Concept resources follow the bundle in both directions. A concept deleted from the bundle now leaves `resources/list` and reads like a URI that was never registered, where before it stayed listed and answered "no readable concept file". A concept that returns is listed and readable again, and a renamed title updates its listed entry. The server announces `notifications/resources/list_changed` when the list changes.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.38.0 | 0.39.0 |
| @effected/git | dependency | updated | 0.42.0 | 0.43.0 |
| @effected/kit | dependency | updated | 0.19.0 | 0.20.0 |
| @effected/markdown | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/mcp-kit | dependency | updated | 0.20.0 | 0.21.0 |
| @effected/schemastore | dependency | updated | 0.37.1 | 0.37.2 |
| @effected/xdg | dependency | updated | 0.31.0 | 0.32.0 |
| @effected/yaml | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/core | dependency | updated | 0.19.2 | 0.19.3 |
| @okfit/engine | dependency | updated | 0.28.0 | 0.29.0 |
| @okfit/profiles | dependency | updated | 0.16.9 | 0.16.10 |

[#608][#608]

### Maintenance

- Concept resources are held in the kit's `McpResourceSet`. [#608][#608]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#608]: https://github.com/spencerbeggs/okfit/pull/608

## 0.15.2

### Bug Fixes

- `list_concepts` filters by a declared type or tag name that matches the request exactly before one that only cleans to it, so two declared names that clean to the same text no longer hide the second [#588][#588]
- `concept_neighbors` finds the bundle a reference lands in when the checkout's paths use backslashes (Windows), instead of reporting `cross_bundle[].bundle` as `null` [#588][#588]
- A concept's `okf://concept/<id>` resource follows a changed title: after any call that loads the own bundle, `resources/list` shows the current title instead of the one from boot [#588][#588]
- `stale_report`'s served description says again that a concept with an unreadable `stale_after` is never fresh, and that a drifted entry carries the reason and the last editor [#588][#588]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/git | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/kit | dependency | updated | 0.18.0 | 0.19.0 |
| @effected/mcp-kit | dependency | updated | 0.19.0 | 0.20.0 |
| @effected/schemastore | dependency | updated | 0.37.0 | 0.37.1 |
| @effected/walker | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/xdg | dependency | updated | 0.30.0 | 0.31.0 |
| @okfit/core | dependency | updated | 0.19.1 | 0.19.2 |
| @okfit/engine | dependency | updated | 0.27.1 | 0.28.0 |
| @okfit/profiles | dependency | updated | 0.16.8 | 0.16.9 |
| @effected/workspaces | devDependency | updated | ^0.51.0 | ^0.51.1 |

[#588][#588]

### Maintenance

- The text cleaning of a mounted bundle's names and messages now comes from the kit's `UntrustedText`, shared with the language server: a joiner between pictographs is kept, a lone surrogate becomes U+FFFD and the blank fillers become a space; ids and paths still lose only breaks, controls, bidi and TAG characters
- The two envelopes of `validate_bundle` and `stale_report` that carry no `ok` are declared so [#588][#588]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#588]: https://github.com/spencerbeggs/okfit/pull/588

## 0.15.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/git | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/glob | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/jsonc | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/markdown | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/mcp-kit | dependency | updated | 0.18.0 | 0.19.0 |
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

## 0.15.0

### Features

- The MCP server now serves the project's whole bundle set, one chosen bundle per call, instead of only the project's own `okf/` bundle.

#### Choosing a bundle

- Every tool takes an optional `bundle` argument naming the bundle to answer from. Without it, the server uses the project's own bundle, or the only present bundle when the project has none of its own.
- The new `list_bundles` tool lists the bundles in the set. The new `okf://bundles` resource gives the same list.
- A project with no bundle of its own is now served. A call there names a bundle with `bundle`.
- A selection the set cannot answer comes back as data, not as a failed call. The refusal tag is one of `BundleRequired`, `UnknownBundle`, `BundleNotMounted`, `BundleInvalid`, `NoBundles` or `ConflictingInputs`.

#### Results

- `describe_vocabulary`, `list_concepts`, `apply_migration_fixes` and a one-bundle `stale_report` now carry `ok: true`, as `get_concept` and `concept_neighbors` already did. `validate_bundle` and `stale_report` with `all: true` keep the CLI's envelope, which has no `ok`: for those two a refusal is `ok === false` and a report has none.
- The served output schema of `describe_vocabulary`, `list_concepts`, `stale_report` and `apply_migration_fixes` is now a union of the result and the refusal. The schema name of `concept_neighbors`' failure member changes from `ConceptNotFound` to `ConceptNeighborsError`.
- Issue messages, errors and findings that quote a mounted bundle's files are reduced to one plain line of at most 500 characters before they reach an answer; the project's own config and bundle text keeps its lines and length. Text of the set that cannot be attributed to the project is one plain line of at most 2000 characters. Every concept id, path and root an answer carries, and the paths in hints, lose only line breaks, controls, bidi and TAG characters. This includes the exported `toConceptSummary`, whose `id` and `path` are now cleaned. The vocabulary `describe_vocabulary` returns follows the same rules: names are cleaned, and a mounted bundle's descriptions and guidance are flattened; `list_concepts` accepts the cleaned type and tag names.

#### Whole-set reports

- `validate_bundle` and `stale_report` take `all: true` to report on every bundle in the set. They return the same envelope as the CLI. `validate_bundle` reports the findings of the set itself, such as a tracked local config file, when no `bundle` is named, as `okfit validate` does.
- A one-bundle result now also carries a one-entry `bundles` list and `config_sources`, so one result shape covers both cases.
- `concept_neighbors` adds `cross_bundle` for links that leave the chosen bundle.

#### Writes

- `apply_migration_fixes` writes the chosen bundle and refuses a read-only one through the engine's write guard. Its result gains `ok: true` and `bundle`.

#### Resources

- `conceptRegistryLayer` is exported, for assembling the concept resources and the toolkit around one shared registry; `ServerLayer` already does so.

- Two calls that finish together no longer register the same new concept twice.

- Concept resources follow the project's own bundle without a server restart.

- Each resource read resolves its bundle at read time. [#584][#584]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.26.0 | 0.27.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#584]: https://github.com/spencerbeggs/okfit/pull/584

## 0.14.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/mcp-kit | dependency | updated | 0.17.0 | 0.18.0 |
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

## 0.14.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/mcp-kit | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/schemastore | dependency | updated | 0.35.1 | 0.36.0 |
| @effected/toml | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/xdg | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/yaml | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/core | dependency | updated | 0.18.0 | 0.18.1 |
| @okfit/engine | dependency | updated | 0.25.1 | 0.25.2 |
| @okfit/profiles | dependency | updated | 0.16.5 | 0.16.6 |
| effect | dependency | updated | 4.1.7 | 4.2.0 |

## 0.14.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.17.1 | 0.18.0 |
| @okfit/engine | dependency | updated | 0.25.0 | 0.25.1 |
| @okfit/profiles | dependency | updated | 0.16.4 | 0.16.5 |

## 0.14.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.24.1 | 0.25.0 |
| @okfit/profiles | dependency | updated | 0.16.3 | 0.16.4 |

## 0.14.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/git | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/kit | dependency | updated | 0.15.0 | 0.16.0 |
| @effected/markdown | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/mcp-kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/schemastore | dependency | updated | 0.35.0 | 0.35.1 |
| @effected/toml | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/xdg | dependency | updated | 0.27.0 | 0.28.0 |
| @okfit/core | dependency | updated | 0.17.0 | 0.17.1 |
| @okfit/engine | dependency | updated | 0.24.0 | 0.24.1 |
| @okfit/profiles | dependency | updated | 0.16.2 | 0.16.3 |

## 0.14.1

### Features

- Part of [#443][#443]; delivers [#445][#445].

- The server refuses a config that declares a bundle set with no bundle of its own, with a message that says to run it inside a bundle's own project or to use the okfit CLI. It serves one bundle.

- The server places its `[bundle]` bundle by the engine's checkout boundary rule first: a `[bundle] path` that goes through a link stored in a declared checkout that leaves it is refused by every tool and resource, and `apply_migration_fixes` refuses to write a bundle a `read` checkout contains (a dry run still plans).

### Bug Fixes

- `apply_migration_fixes` failure text ends its reason with a single period before the hint, with no doubled punctuation.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | 0.31.1 | 0.34.0 |
| @effected/git | dependency | updated | 0.34.0 | 0.36.0 |
| @effected/kit | dependency | updated | 0.14.0 | 0.15.0 |
| @effected/markdown | dependency | updated | 0.32.0 | 0.34.0 |
| @effected/mcp-kit | dependency | updated | 0.15.2 | 0.16.0 |
| @effected/schemastore | dependency | updated | 0.33.2 | 0.35.0 |
| @effected/toml | dependency | updated | 0.20.0 | 0.21.0 |
| @effected/walker | dependency | updated | 0.32.0 | 0.33.0 |
| @effected/xdg | dependency | updated | 0.24.0 | 0.27.0 |
| @okfit/core | dependency | updated | 0.16.0 | 0.17.0 |
| @okfit/engine | dependency | updated | 0.23.0 | 0.24.0 |
| @okfit/profiles | dependency | updated | 0.16.1 | 0.16.2 |

[#443]: https://github.com/spencerbeggs/okfit/issues/443

[#445]: https://github.com/spencerbeggs/okfit/issues/445

## 0.14.0

### Breaking Changes

- The server is no longer read-only as a whole. Until now every tool only read the bundle, and a client or permission allowlist may have relied on that. The server instructions now say that every tool but `apply_migration_fixes` is read-only. A client that auto-approves the server's tools on the strength of "read-only" should review the new tool first.

### Features

#### `apply_migration_fixes`

- A new tool that plans and, unless `dry_run` is set, writes the two safe OKF 0.3 fixes (declaring `okf_version` and rewriting root-only links), for an agent without a shell (#489).

- `dry_run` defaults to `false`; run it with `dry_run: true` first to see the plan

- A fix the engine declines, such as a file that is a symbolic link, links out of the bundle or changed since the plan, comes back as data in `refused`, not as a failure

- Nothing is written through a link, even one that stays in the bundle; the fix is made on the file the link points to

- A failed call's message ends with a period, so the remediation that follows reads as its own sentence

- It never writes `generated.at`, `verified`, `x-okfit-integrity.verified` or the config, and writes only inside the bundle

- Each write is confined to the bundle root (`AtomicFile.write` with `confineTo`), so a link at the file or at a directory below the root is refused, checked again before the temp file opens and just before the rename. A link swapped in between that last check and the rename call can still redirect the rename, because the file system names files by path (effected#1452)

- Calls run one at a time

#### `validate_bundle`

- Takes an optional `target` (`"0.3"`) that adds the migration findings to its report

### Bug Fixes

- Concept resources re-check containment on every read and read the file confined, so a link swapped in after the bundle loaded cannot serve outside content (#460)
- Resource errors name the bundle-relative path instead of the absolute path
- A file that changed during a read is reported as transient: `"<path>" changed while it was read; try again`, quoting the path as the CLI does
- `get_concept` and `concept_neighbors` answer a concept that changed during the read with reason `changed-during-read` and "changed while it was read; try again", not "no concept"

### Refactoring

- `validate_bundle` and `describe_vocabulary` take the config path from the engine's resolved config. No behaviour change (#506)

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.5 | 4.1.7 |
| @effected/config-file | dependency | updated | 0.29.0 | 0.31.1 |
| @effected/markdown | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/mcp-kit | dependency | updated | 0.15.1 | 0.15.2 |
| @effected/schemastore | dependency | updated | 0.33.1 | 0.33.2 |
| @effected/walker | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/xdg | dependency | updated | 0.22.0 | 0.24.0 |
| @effected/yaml | dependency | updated | 0.30.0 | 0.31.0 |
| @okfit/core | dependency | updated | 0.15.0 | 0.16.0 |
| @okfit/engine | dependency | updated | 0.22.0 | 0.23.0 |
| @okfit/profiles | dependency | updated | 0.16.0 | 0.16.1 |
| effect | dependency | updated | 4.1.5 | 4.1.7 |

## 0.13.0

### Breaking Changes

- Trust tiers now follow OKF 0.3 §5.3: only verification events dated at or after a concept's last change count. A concept that was verified before its last change used to report `human-reviewed` or `machine-confirmed` and now reports `unverified`, in tool results and in the `list_concepts` `verified` filter. A client that relied on the old tier must re-verify those concepts (`okfit verify`) or handle the lower tier.

- `describe_vocabulary` preset frontmatter keys use the prefixed names for the built-in profile fields.

- `get_concept.frontmatter` passes the file's frontmatter through, so it carries `x-okfit-integrity` and the prefixed profile keys; a bundle that has not been migrated shows the old keys until `okfit sync` runs.

- The derived `integrity: current|drifted|none` signal keeps its name.

### Features

- `list_concepts` accepts `current` and the `unknown` status.
- `get_concept` returns `raw_status`, `staleness` and `replacement`.
- `stale_report` returns `malformed`, listing unreadable `stale_after` values.
- The `limit` and `now` parameters of `list_concepts`, `stale_report` and `validate_bundle` carry their own descriptions (the default page size 200; an ISO-8601 instant or a date), and the `now` refusal hint names the date form.
- `validate_bundle` may return `okf_version: null` for a bundle that declares no version.
- `drift.reason` may now be `verified-before-change`.
- The `list_concepts` `verified` filter description changed: `true` matches a current, bound human verification, and `false` matches concepts with no current verification (tier unverified).
- `validate_bundle`'s result gains `summary.migration_findings`, always present. It is `0` because the tool has no `target` input. A client that checks the report against a closed shape must allow the new field.
- `validate_bundle` reports the new `non-concept-unlisted` lint, which flags a Markdown file with no frontmatter or no `type` that matches no `[bundle] non_concepts` glob. It is silent unless the project sets `non_concepts`.

### Bug Fixes

- `okf://index` refuses a root `index.md` that is a symlink out of the bundle or dangling (`index.md links out of the bundle`) instead of serving the outside file.
- `get_concept`'s `status` may be `unknown` for a concept whose status is outside the known vocabulary.
- `validate_bundle`'s stale-version warning names the config file.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/glob | dependency | updated | 0.23.0 | 0.23.1 |
| @effected/markdown | dependency | updated | 0.29.0 | 0.30.0 |
| @okfit/core | dependency | updated | 0.14.0 | 0.15.0 |
| @okfit/engine | dependency | updated | 0.21.2 | 0.22.0 |
| @okfit/profiles | dependency | updated | 0.15.2 | 0.16.0 |

## 0.12.10

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/engine | dependency | updated | 0.21.1 | 0.21.2 |
| @okfit/profiles | dependency | updated | 0.15.1 | 0.15.2 |

## 0.12.9

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.4 | 4.1.5 |
| @effected/git | dependency | updated | 0.32.0 | 0.33.0 |
| @effected/mcp-kit | dependency | updated | 0.15.0 | 0.15.1 |
| @okfit/engine | dependency | updated | 0.21.0 | 0.21.1 |
| @okfit/profiles | dependency | updated | 0.15.0 | 0.15.1 |
| effect | dependency | updated | 4.1.4 | 4.1.5 |

## 0.12.8

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.5 | 0.14.0 |
| @okfit/engine | dependency | updated | 0.20.7 | 0.21.0 |
| @okfit/profiles | dependency | updated | 0.14.7 | 0.15.0 |

## 0.12.7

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

## 0.12.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | 0.33.0 | 0.33.1 |
| @okfit/engine | dependency | updated | 0.20.5 | 0.20.6 |

## 0.12.5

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

## 0.12.4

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
| @effected/markdown | dependency | updated | ^0.29.0 | 0.29.0 |
| @effected/mcp-kit | dependency | updated | ^0.15.0 | 0.15.0 |
| @effected/schemastore | dependency | updated | ^0.32.0 | 0.32.0 |
| @effected/source | dependency | updated | ^0.5.0 | 0.5.0 |
| @effected/toml | dependency | updated | ^0.20.0 | 0.20.0 |
| @effected/walker | dependency | updated | ^0.28.0 | 0.28.0 |
| @effected/xdg | dependency | updated | ^0.20.1 | 0.20.1 |
| @effected/yaml | dependency | updated | ^0.30.0 | 0.30.0 |
| @okfit/engine | dependency | updated | 0.20.3 | 0.20.4 |
| effect | dependency | updated | 4.1.3 | 4.1.4 |

## 0.12.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.27.0 | ^0.27.1 |
| @effected/walker | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/xdg | dependency | updated | ^0.20.0 | ^0.20.1 |
| @okfit/core | dependency | updated | 0.13.2 | 0.13.3 |
| @okfit/engine | dependency | updated | 0.20.2 | 0.20.3 |
| @okfit/profiles | dependency | updated | 0.14.4 | 0.14.5 |

## 0.12.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ~4.1.2 | 4.1.3 |
| @effected/config-file | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/git | dependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/glob | dependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/jsonc | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/kit | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/markdown | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/mcp-kit | dependency | updated | ^0.14.0 | ^0.15.0 |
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

## 0.12.1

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

## 0.12.0

### Features

- `tools/list` on the stateless `2026-07-28` protocol now lets a client cache the tool list privately for one hour. Resource lists and `server/discover` stay uncached. [#362][#362]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/glob | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/jsonc | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/kit | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/markdown | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/mcp-kit | dependency | updated | ^0.13.0 | ^0.14.0 |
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

## 0.11.1

### Refactoring

- Imports the kit's MCP and engine libraries under their new names, `@effected/mcp-kit` (was `@effected/mcp`) and `@effected/kit` (was `@effected/engine`). The served tools and their wire output are unchanged. [#357][#357]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/engine | dependency | removed | ^0.11.0 | — |
| @effected/mcp | dependency | removed | ^0.12.0 | — |
| @effect/platform-node | dependency | updated | ~4.1.1 | ~4.1.2 |
| @effected/config-file | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/git | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/glob | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/jsonc | dependency | updated | ^0.22.0 | ^0.23.0 |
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
| @effected/mcp-kit | dependency | added | — | ^0.13.0 |

[#357][#357]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#357]: https://github.com/spencerbeggs/okfit/pull/357

## 0.11.0

### Breaking Changes

- Tools and resources are now registered through `McpStdio.layer({ registrations })`, built before the first request (build logs go to stderr). Tools no longer declare `dependencies`. Wire behaviour is unchanged.
- `PlatformServices` now includes `Digest.Digest`, so hosts must provide a digest layer (for example `NodeCrypto.layerDigest` from `@effect/platform-node`).
- `ServerLayer` now outputs `McpServer | McpRequest<"Requires", Scope>` instead of `never`.

### Features

- New exported type `ToolServices` describing the services tools require. [#354][#354]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.7 | ~4.1.1 |
| @effected/config-file | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/engine | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/git | dependency | updated | ^0.27.0 | ^0.29.0 |
| @effected/glob | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/jsonc | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/markdown | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/mcp | dependency | updated | ^0.11.0 | ^0.12.0 |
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

## 0.10.1

### Bug Fixes

- Tool failure text renders through `ErrorText.describe`: a non-`Error` value without a `message` now appears as JSON rather than `[object Object]`. [#339][#339]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.6 | ^4.0.7 |
| @effected/config-file | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/engine | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/git | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/glob | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/jsonc | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/markdown | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/mcp | dependency | updated | ^0.10.0 | ^0.11.0 |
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

## 0.10.0

### Breaking Changes

- `get_concept` and `concept_neighbors` no longer answer an id that names no concept with an `isError: true` result. It is an expected outcome, so it now comes back on the success channel (`isError` unset) as `@effected/mcp`'s `ToolOutcome` envelope:

```json
{ "ok": false, "error": { "_tag": "QueryConceptNotFoundError", "id": "metrics/nope", "reason": "not-a-concept", "message": "no concept \"metrics/nope\" in this bundle", "remediation": { "hint": "Call list_concepts to see the ids this bundle contains.", "suggestedTool": "list_concepts" } } }
```

- `reason` is `empty-id` or `not-a-concept`. A found result now carries `ok: true` beside its existing fields, so a client discriminates on `ok`. Every other failure (config, an unreadable bundle, an invalid argument) is still `isError: true` with the remediation in the message text.

### Features

- Exports `ConceptNotFound`, `GetConceptFound` and `ConceptNeighborsFound`; `GetConceptSuccess` and `ConceptNeighborsSuccess` are now the envelope unions, served with the failure member under `$defs/ConceptNotFound`.
- The server instructions describe the not-found envelope. [#334][#334]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/engine | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/git | dependency | updated | ^0.25.1 | ^0.26.0 |
| @effected/glob | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/jsonc | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/mcp | dependency | updated | ^0.9.0 | ^0.10.0 |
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

## 0.9.8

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

## 0.9.7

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

## 0.9.6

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

[#316][#316]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#316]: https://github.com/spencerbeggs/okfit/pull/316

## 0.9.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.5 | ^4.0.6 |
| @effected/config-file | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/engine | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/git | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/glob | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/jsonc | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/markdown | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/mcp | dependency | updated | ^0.8.0 | ^0.9.0 |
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

## 0.9.4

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

## 0.9.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.4 | ^4.0.5 |
| @effected/config-file | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/engine | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/git | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/glob | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/jsonc | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/markdown | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/mcp | dependency | updated | ^0.7.0 | ^0.8.0 |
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

## 0.9.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.3 | ^4.0.4 |
| @effected/config-file | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/engine | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/git | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/glob | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/jsonc | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/markdown | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/mcp | dependency | updated | ^0.6.0 | ^0.7.0 |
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

## 0.9.1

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

## 0.9.0

### Breaking Changes

- The `verified` parameter of `list_concepts` now selects verified concepts whose content is still current, not any concept ever verified. Pass `drifted` to find concepts edited after verification. [#280][#280]

### Features

- `list_concepts` accepts `verified`, `drifted`, `stale` and `now` parameters to filter by trust signal
- Concept summaries carry `tier`, `integrity` and `stale`
- `get_concept` returns `tier`, `integrity` and `stale`, plus `drift` when a verified concept's content changed
- `stale_report` includes a `drifted` list
- The server instructions explain the trust signal to agents
- Trust signals honour the \[actors\].humans allow-list
- The prior_integrity and drift reason enums include actor-not-allowed [#281][#281]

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
| @effected/markdown | dependency | updated | ^0.15.2 | ^0.15.2 |
| @effected/mcp | dependency | updated | ^0.5.1 | ^0.5.1 |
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

### Maintenance

- Validation results now surface the `verified-drift` lint and the integrity frontmatter family [#278][#278]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#277]: https://github.com/spencerbeggs/okfit/pull/277

[#278]: https://github.com/spencerbeggs/okfit/pull/278

[#280]: https://github.com/spencerbeggs/okfit/pull/280

[#281]: https://github.com/spencerbeggs/okfit/pull/281

[#282]: https://github.com/spencerbeggs/okfit/pull/282

## 0.8.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.21.3 | ^0.21.4 |
| @okfit/engine | dependency | updated | 0.14.0 | 0.14.1 |

[#273][#273]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#273]: https://github.com/spencerbeggs/okfit/pull/273

## 0.8.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.9.1 | 0.9.2 |
| @okfit/engine | dependency | updated | 0.13.2 | 0.14.0 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.9.0 |

## 0.8.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.21.2 | ^0.21.3 |
| @okfit/engine | dependency | updated | 0.13.1 | 0.13.2 |

[#263][#263]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#263]: https://github.com/spencerbeggs/okfit/pull/263

## 0.8.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.1 | ^4.0.2 |
| @effected/schemastore | dependency | updated | ^0.21.1 | ^0.21.2 |
| @okfit/engine | dependency | updated | 0.13.0 | 0.13.1 |
| effect | dependency | updated | ^4.0.1 | ^4.0.2 |

[#261][#261]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#261]: https://github.com/spencerbeggs/okfit/pull/261

## 0.8.0

### Breaking Changes

- `McpToolError` is now `@effected/mcp`'s `ToolRefusal`. The `ConfigError`, `BundleNotFound`, `ConceptNotFound`, `UnknownVocabulary` and `InvalidArgument` exports are removed; a failed call still reaches the client as `isError: true` with the same message text, but there is no per-failure tag to match on.

### Features

- The `okfit-mcp` bin installs its crash guards through `McpGuard.run` with an `exitBeforeConnect` policy: a stray exception before the server is serving exits `1`, and one after it is logged to stderr while the server keeps answering.

### Tests

- The suite pins both halves of the crash policy against the built bin, and negotiates protocol versions through `McpHarness.initializeWith`. [#251][#251]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.0 | ^4.0.1 |
| @effected/config-file | dependency | updated | ^0.14.0 | ^0.14.2 |
| @effected/engine | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/jsonc | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/markdown | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/mcp | dependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/schemastore | dependency | updated | ^0.20.0 | ^0.21.1 |
| @effected/toml | dependency | updated | ^0.11.0 | ^0.11.1 |
| @effected/yaml | dependency | updated | ^0.19.0 | ^0.19.1 |
| @okfit/core | dependency | updated | 0.9.0 | 0.9.1 |
| @okfit/engine | dependency | updated | 0.12.0 | 0.13.0 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.9.0 |
| effect | dependency | updated | ^4.0.0 | ^4.0.1 |

[#251][#251]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#251]: https://github.com/spencerbeggs/okfit/pull/251

## 0.7.0

### Features

- `describe_vocabulary` now returns `docs_presets`, the resolved profile's Surface templates (each with `name`, `description`, `additive`, and `surfaces`). It is an empty array when the profile is none. [#237][#237]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.5 | 0.9.0 |
| @okfit/engine | dependency | updated | 0.11.1 | 0.12.0 |
| @okfit/profiles | dependency | updated | 0.8.3 | 0.9.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#237]: https://github.com/spencerbeggs/okfit/pull/237

## 0.6.8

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

## 0.6.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.118 | ^4.0.0 |
| @effected/config-file | dependency | updated | ^0.13.1 | ^0.14.0 |
| @effected/engine | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/git | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/glob | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/jsonc | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/markdown | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/mcp | dependency | updated | ^0.3.0 | ^0.4.0 |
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

## 0.6.6

### Refactoring

- `list_concepts`, `get_concept` and `concept_neighbors` now delegate to `@okfit/engine`'s `ConceptQuery`; the tool contracts are unchanged [#213][#213]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.9.4 | 0.10.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#213]: https://github.com/spencerbeggs/okfit/pull/213

## 0.6.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/xdg | dependency | updated | ^0.8.1 | ^0.8.2 |
| @okfit/engine | dependency | updated | 0.9.3 | 0.9.4 |

[#209][#209]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#209]: https://github.com/spencerbeggs/okfit/pull/209

## 0.6.4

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

## 0.6.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.16.0 | ^0.17.0 |
| @okfit/core | dependency | updated | 0.8.1 | 0.8.2 |
| @okfit/engine | dependency | updated | 0.9.1 | 0.9.2 |
| @okfit/profiles | dependency | updated | 0.8.1 | 0.8.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.6.2

### Bug Fixes

- Declared the `@effected/*` peers that `@okfit/core` and `@okfit/profiles` require, so installs no longer satisfy them from whatever version sits at the consumer root [#196][#196]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/engine | dependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/git | dependency | updated | ^0.17.0 | ^0.18.1 |
| @effected/mcp | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/xdg | dependency | updated | ^0.7.0 | ^0.8.0 |
| @okfit/core | dependency | updated | 0.8.0 | 0.8.1 |
| @okfit/engine | dependency | updated | 0.9.0 | 0.9.1 |
| @okfit/profiles | dependency | updated | 0.8.0 | 0.8.1 |
| effect | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/config-file | dependency | added | — | ^0.13.0 |
| @effected/glob | dependency | added | — | ^0.9.0 |
| @effected/jsonc | dependency | added | — | ^0.14.0 |
| @effected/markdown | dependency | added | — | ^0.14.0 |
| @effected/schemastore | dependency | added | — | ^0.16.0 |
| @effected/toml | dependency | added | — | ^0.10.0 |
| @effected/walker | dependency | added | — | ^0.13.0 |
| @effected/yaml | dependency | added | — | ^0.18.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#196]: https://github.com/spencerbeggs/okfit/pull/196

## 0.6.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/mcp | dependency | updated | ^0.1.1 | ^0.2.0 |

[#192][#192]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#192]: https://github.com/spencerbeggs/okfit/pull/192

## 0.6.0

### Breaking Changes

- Every served tool's `inputSchema` is now closed (`additionalProperties: false`
  at every object node), and a `tools/call` whose arguments include a key the
  schema does not declare now fails, naming every unknown key at every depth
  plus the accepted params at that level, instead of the argument being
  silently dropped. The failure shape depends on the negotiated protocol
  revision: on `2025-11-25` and `2026-07-28` (Claude Code's default path) the
  client gets a normal `tools/call` result with `isError: true` and the text
  `Unrecognized parameter(s): …`; only `2025-06-18` returns a JSON-RPC
  `InvalidParams` (`-32602`).

- **Upgrade action:** send only a tool's declared arguments. A client that
  previously sent extra or speculative keys alongside a valid call will now get
  a hard failure instead of having those keys ignored.

```jsonc
// Before: `extra` was silently dropped, the call succeeded
{ "name": "get_concept", "arguments": { "id": "decisions/cli-exit-codes", "extra": 1 } }

// Now (2025-11-25 / 2026-07-28): isError: true, "Unrecognized parameter(s): extra..."
// Now (2025-06-18): JSON-RPC error -32602 (InvalidParams)
```

- `@okfit/mcp`'s barrel (`src/index.ts`) drops two `@public` functions and
  widens a `@public` schema:

- `composeRemediatedMessage` and `truncateEchoed` are no longer exported.
  **Upgrade action:** use `@effected/mcp`'s `ToolFailure.message(raw, remediation)` and `ToolFailure.truncate(value, limit?)` in their place.

- `Remediation` (`{ hint, suggestedTool? }`) is replaced by
  `@effected/engine`'s `Remediation`, which additionally accepts an optional
  `suggestedArgs?: Record<string, unknown>`. Every `McpToolError` member's
  schema now accepts that key. `Remediation` is now re-exported from
  `@effected/engine`, not declared by this package.

### Bug Fixes

- A stdin line that is not valid JSON now gets a JSON-RPC `-32700` reply and the server keeps serving, instead of wedging permanently on the first bad line.
- Valid JSON that is not a JSON-RPC request or notification (for example a bare `null`) now gets a JSON-RPC `-32600` reply and the server keeps serving.
- An unexpanded literal `${CLAUDE_PROJECT_DIR}` placeholder in the environment is now ignored rather than used as the project root, so a host that leaves the variable unexpanded on some launch paths falls through to the next candidate. Likewise, an empty or whitespace-only `OKFIT_PROJECT_DIR` or `CLAUDE_PROJECT_DIR` is now skipped instead of used as-is -- previously `OKFIT_PROJECT_DIR=""` was returned verbatim, since `??` does not skip an empty string. `OKFIT_PROJECT_DIR` still takes precedence over `CLAUDE_PROJECT_DIR`, and the working directory is used only when both keys are unset, empty/whitespace-only, or an unexpanded placeholder. [#186][#186]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.8.0 | 0.9.0 |
| @effected/engine | dependency | added | — | ^0.1.0 |
| @effected/mcp | dependency | added | — | ^0.1.0 |

[#187][#187]

[#186][#186]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#186]: https://github.com/spencerbeggs/okfit/pull/186

[#187]: https://github.com/spencerbeggs/okfit/pull/187

## 0.5.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.4 | 0.8.0 |
| @okfit/engine | dependency | updated | 0.7.5 | 0.8.0 |
| @okfit/profiles | dependency | updated | 0.7.5 | 0.8.0 |

## 0.5.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |
| @effected/git | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/xdg | dependency | updated | ^0.6.1 | ^0.7.0 |
| @okfit/core | dependency | updated | 0.7.3 | 0.7.4 |
| @okfit/engine | dependency | updated | 0.7.4 | 0.7.5 |
| @okfit/profiles | dependency | updated | 0.7.4 | 0.7.5 |
| effect | dependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |

[#173][#173]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#173]: https://github.com/spencerbeggs/okfit/pull/173

## 0.5.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/xdg | dependency | updated | ^0.6.0 | ^0.6.1 |
| @okfit/core | dependency | updated | 0.7.2 | 0.7.3 |
| @okfit/engine | dependency | updated | 0.7.3 | 0.7.4 |
| @okfit/profiles | dependency | updated | 0.7.4 | 0.7.4 |

[#169][#169]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#169]: https://github.com/spencerbeggs/okfit/pull/169

## 0.5.0

### Features

#### MCP protocol 2026-07-28 and server instructions

- `okfit-mcp` now offers three protocol adapters, newest first: `2026-07-28`, `2025-11-25` and `2025-06-18`. `2026-07-28` is the stateless revision (MCP SEP-2575): a client opens with `server/discover` instead of `initialize`, every request self-identifies through `params._meta`, and every result is wrapped in the stateless frame (`resultType`, `_meta["io.modelcontextprotocol/serverInfo"]`, `ttlMs`, `cacheScope`). The two stateful adapters stay, so a client that opens with `initialize` is served exactly as before.

- Measured against Claude Code 2.1.278: by default (or with `MCP_PROTOCOL_NEGOTIATION=legacy`) it opens with `initialize` and negotiates `2025-11-25`; with `MCP_PROTOCOL_NEGOTIATION=auto` it opens with `server/discover` and runs on `2026-07-28`. Both paths call tools successfully.

- The server now also registers `instructions`, an agent-facing orientation (which tool to call first, the id format, the success and failure envelopes), surfaced in both the `initialize` and the `server/discover` results. It is exported as `SERVER_INSTRUCTIONS`.

- Invalid tool parameters remain a JSON-RPC `-32602` error on `2025-06-18` and an `isError: true` result on `2025-11-25` and `2026-07-28`; this is the per-revision behaviour of the runtime, not a change in this release.

- Under effect `4.0.0-rc.116` a declared tool failure (`isError: true`, message in `content[0].text`) is no longer accompanied by a log line on stderr; only an internal failure is logged. [#162][#162]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |
| @effected/git | dependency | updated | ^0.15.2 | ^0.16.0 |
| @effected/xdg | dependency | updated | ^0.5.3 | ^0.6.0 |
| @okfit/core | dependency | updated | 0.7.1 | 0.7.2 |
| @okfit/engine | dependency | updated | 0.7.2 | 0.7.3 |
| @okfit/profiles | dependency | updated | 0.7.3 | 0.7.4 |
| effect | dependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |

[#162][#162]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#162]: https://github.com/spencerbeggs/okfit/pull/162

## 0.4.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | ^0.15.1 | ^0.15.2 |
| @effected/xdg | dependency | updated | ^0.5.2 | ^0.5.3 |
| @okfit/engine | dependency | updated | 0.7.1 | 0.7.2 |

[#156][#156]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#156]: https://github.com/spencerbeggs/okfit/pull/156

## 0.4.1

### Bug Fixes

- fixes pnpm v12 clsure issues

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.0 | 0.7.1 |
| @okfit/engine | dependency | updated | 0.7.0 | 0.7.1 |
| @okfit/profiles | dependency | updated | 0.7.2 | 0.7.3 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.4.0

### Features

#### Distribution-aware server and `main()`

- `ServerLayer` accepts a new optional second argument of the new exported `ServerOptions` type, and `main()` accepts the new exported `MainOptions` type — both carry an optional `distribution: { name, version }` threaded into `validate_bundle`'s rendered envelope:

```ts
import { ServerLayer } from "@okfit/mcp";

ServerLayer(projectRoot, { distribution: { name: "@okfit/plugin", version: "0.3.7" } });
```

- Both options are optional and default to no distribution, so existing callers are unaffected. [#139][#139]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.6.0 | 0.7.0 |
| @okfit/engine | dependency | updated | 0.6.0 | 0.7.0 |
| @okfit/profiles | dependency | updated | 0.7.1 | 0.7.2 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#139]: https://github.com/spencerbeggs/okfit/pull/139

## 0.3.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.5.0 | 0.6.0 |
| @okfit/engine | dependency | updated | 0.5.0 | 0.6.0 |
| @okfit/profiles | dependency | updated | 0.7.0 | 0.7.1 |

## 0.3.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/xdg | dependency | updated | ^0.5.1 | ^0.5.2 |
| @okfit/core | dependency | updated | 0.4.1 | 0.5.0 |
| @okfit/engine | dependency | updated | 0.4.1 | 0.5.0 |
| @okfit/profiles | dependency | updated | 0.6.0 | 0.7.0 |

[#121][#121]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#121]: https://github.com/spencerbeggs/okfit/pull/121

## 0.3.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.4.0 | 0.4.1 |
| @okfit/profiles | dependency | updated | 0.5.0 | 0.6.0 |

## 0.3.4

### Features

- The `okfit validate --format json` envelope (and the MCP `validate_bundle` report, which reuses it) gains a `producer` field naming the package that produced the report: `okfit` from the CLI, `@okfit/mcp` from the MCP server. `okfit_version` was already that package's own version, so the two reports over one bundle legitimately differ there; `producer` labels why. [#91][#91]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.4.0 | 0.4.1 |
| @okfit/engine | dependency | updated | 0.3.0 | 0.4.0 |
| @okfit/profiles | dependency | updated | 0.4.0 | 0.5.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#91]: https://github.com/spencerbeggs/okfit/pull/91

## 0.3.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/xdg | dependency | updated | ^0.5.0 | ^0.5.1 |
| @okfit/core | dependency | updated | 0.3.1 | 0.4.0 |
| @okfit/engine | dependency | updated | 0.2.1 | 0.3.0 |
| @okfit/profiles | dependency | updated | 0.3.1 | 0.4.0 |

[#64][#64]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#64]: https://github.com/spencerbeggs/okfit/pull/64

## 0.3.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |
| @effected/git | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/xdg | dependency | updated | ^0.4.1 | ^0.5.0 |
| @okfit/core | dependency | updated | 0.3.0 | 0.3.1 |
| @okfit/engine | dependency | updated | 0.2.0 | 0.2.1 |
| @okfit/profiles | dependency | updated | 0.3.0 | 0.3.1 |
| effect | dependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |

[#55][#55]

### Other

- Served tool input schemas now declare `additionalProperties: true` on every object with declared properties instead of `false`. Effect's JSON Schema generator leaves unmodeled properties open by default since rc.113, matching the decoder, and `Tool` compiles input schemas without options; unknown keys in a tool call were already ignored at runtime, so only the advertised schema changes. [#55][#55]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#55]: https://github.com/spencerbeggs/okfit/pull/55

## 0.3.1

### Bug Fixes

- `validate_bundle` now declares `Crypto.Crypto` among its dependencies,
  matching the `Crypto.Crypto` requirement `@okfit/profiles`' two-tier
  `generated-at-drift` lint (issue #19) now carries. The tool's parameters
  and output shape are unchanged; this only wires the dependency the
  underlying lint already needed to run correctly. [#49][#49]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.2.0 | 0.3.0 |
| @okfit/engine | dependency | updated | 0.1.0 | 0.2.0 |
| @okfit/profiles | dependency | updated | 0.2.0 | 0.3.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#49]: https://github.com/spencerbeggs/okfit/pull/49

## 0.3.0

### Features

- `@okfit/mcp` no longer depends on `@okfit/cli`. It now depends on `@okfit/engine` directly for the platform layer, config discovery, and the validate/verify/sync/init/context programs it needs.

- `pnpm add -D @okfit/mcp` no longer resolves `@effected/cli` or the CLI's command tree

- `@okfit/mcp` continues to resolve the same user-level config directory as `@okfit/cli`, since both now provide the same `@okfit/engine` `OkfitPlatform` layer

- `@okfit/mcp`'s `./main` export condition (`src/main.ts`, the assembled program) is now supported public surface — it is what `@okfit/plugin`'s bin shims import [#28][#28]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.0.0 | 0.1.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#28]: https://github.com/spencerbeggs/okfit/pull/28

## 0.2.0

### Features

- First usable release of `@okfit/mcp`: a Model Context Protocol server, `okfit-mcp`, exposing an OKF bundle to agents over stdio. The server is read-only — no tool or resource ever writes to the bundle, the config, or anywhere else.

- The server resolves its project root as `OKFIT_PROJECT_DIR` → `CLAUDE_PROJECT_DIR` → the process's current working directory, with no command-line flags.

#### Six tools

| Tool | Returns |
| --- | --- |
| `describe_vocabulary` | Resolved project/bundle roots, active profile, agent actor, and the config's declared type and tag vocabulary. |
| `list_concepts` | Concept summaries, filterable by type, tags, and status; paginated with `limit`/`offset`. |
| `get_concept` | One concept's full decoded frontmatter, raw markdown text, bundle-relative path, and outgoing links. |
| `concept_neighbors` | A concept's graph neighbours — everything it links to and everything that links to it. |
| `stale_report` | Every concept past its `stale_after` instant, as of now or an explicit instant. |
| `validate_bundle` | The same conformance and lint report `okfit validate --format json` produces. |

#### Two resources

- `okf://index` re-reads the bundle's root `index.md` from disk on every call. `okf://concept/<id>` registers one static resource per concept, loaded when the server starts; edits to an already-listed concept are picked up live, but a concept added or removed after boot needs a server restart to appear.

- A failing tool call reaches the client as `isError: true`, with the remediation hint folded into the message text, across five typed error cases: `ConfigError`, `BundleNotFound`, `ConceptNotFound`, `UnknownVocabulary`, and `InvalidArgument`. [#16][#16]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/cli | dependency | updated | 0.1.0 | 0.2.0 |
| @okfit/core | dependency | updated | 0.1.0 | 0.2.0 |
| @okfit/profiles | dependency | updated | 0.1.0 | 0.2.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#16]: https://github.com/spencerbeggs/okfit/pull/16

## 0.1.0

### Features

- Bootstrap the okfit monorepo with package skeletons for core, profiles, cli, mcp, plugin, and the Claude Code plugin.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.0.0 | 0.1.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!
