# @okfit/cli

## 0.34.0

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

## 0.33.0

### Features

- `okfit context --type <Type>` prints one concept type alone and in full: its guidance, required keys, fields with their allowed values, scaffold and body sections. Repeat the flag for more types. It works with `--bundle` and `--format json`, and refuses a type the config does not declare with the names of the ones it does. The whole context is too long for an agent that is about to write one concept.
- `@okfit/engine` exports `ContextTypesEnvelope` and `contextTypesEnvelope`, the JSON behind it. [#864][#864]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.39.3 | 0.40.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#864]: https://github.com/okfit-dev/okfit/pull/864

## 0.32.1

### Bug Fixes

- The JSON Schema document of the config file names its address in `okfit-dev/okfit`, where the repository is now, and `okfit init` writes that address in the `#:schema` line of a new config. To move a config you already have, change `spencerbeggs/okfit` to `okfit-dev/okfit` in that line. [#857][#857]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.28.0 | 0.28.1 |
| @okfit/engine | dependency | updated | 0.39.2 | 0.39.3 |
| @okfit/profiles | dependency | updated | 0.23.2 | 0.24.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#857]: https://github.com/okfit-dev/okfit/pull/857

## 0.32.0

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

## 0.31.1

### Bug Fixes

- `okfit bundles add` and `okfit bundles mount` work for a new submodule whose `branch` is not the repository's default branch. The add failed with `is not a commit and a branch … cannot be created from it`. [#850][#850]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.39.0 | 0.39.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#850]: https://github.com/okfit-dev/okfit/pull/850

## 0.31.0

### Features

- `sparse` in `[checkouts.<name>]`, and `--sparse` of `okfit bundles add`, list the files and directories of a mounted repository to check out. Its okfit config always comes along:

  ```toml
  [checkouts.shared]
  repo = "acme/shared"
  kind = "submodule"
  path = "okf"
  sparse = ["tooling", "website"]
  ```

- `okfit bundles add` and `okfit bundles mount` get a new submodule with one commit of history.

- `okfit bundles mount` moves a clean submodule forward to the commit that the project records, for example after a pull.

### Bug Fixes

- A knowledge repository can keep its config in `.config/okfit.toml` or `.okfit.toml`. It needs a `[bundle_set]` and a `[contribute]` table there and no `[bundle]`. Before, only a root `okfit.toml` gave a mounted repository its bundles.
- `bundles = [...]` no longer hides the bundles of a repository that keeps them in a subfolder. It chooses bundles, and `sparse` chooses files.
- `okfit bundles mount` works in a second worktree of a project whose main checkout has the submodule.
- `okfit bundles submit` works from a fresh clone whose submodule is behind the followed branch. It was refused because of a commit that nobody had made.
- `okfit sync --staged` works in a pre-commit hook of a project that mounts a submodule. It failed with an error about the git config of the mounted repository. [#848][#848]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.26.0 | 0.27.0 |
| @okfit/engine | dependency | updated | 0.38.0 | 0.39.0 |
| @okfit/profiles | dependency | updated | 0.23.0 | 0.23.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#848]: https://github.com/okfit-dev/okfit/pull/848

## 0.30.0

### Breaking Changes

#### A `[styles]` table in `okfit.toml` no longer works

- okfit reports it as `config-unknown-key`, and the changes it made to a style have no effect.

- **Migration:** move them to a plugin whose style extends `okfit/plain`, declare the plugin in `[plugins.<name>]` and write `style = "<plugin>/<style>"` under `[bundle]`. The README of `@okfit/sdk` has an example. A config that only selects `plain` needs no change.

#### `style` of `okfit context --format json` is a summary

- `guidance` is gone. `limits`, `groups`, `rules` and `lookup` are new, and `name` is the full name, such as `okfit/plain`.

- **Migration:** run `okfit style --format json` for the rules.

### Features

#### `okfit style`

- Look up a writing rule, or a word before you choose it:

```console
$ okfit style --word "in order to"
"in order to": write "to" (okfit/to)
  particle: Gives the purpose of an action.
  Write "to" alone before the verb.
```

- `okfit style` lists the rules of the selected style, and `okfit style <name>` prints one rule, group or style.
- `okfit style --check` runs the rules on their own examples, and exits `1` when one is wrong.
- `okfit style --graph mermaid` (or `dot`) prints the rules and their connections as a diagram.

#### More findings for a bundle that selects `plain`

- `plain` has 44 rules in place of four phrases and a limit. `okfit validate` and `okfit lint` can report new words as `warn`. New at `info` are a paragraph of more than eight sentences and "since" after a comma. A text in parentheses counts as one word of its sentence and is measured on its own. Each message ends with the name of its rule. To keep a kind of finding out, set `style_avoid`, `style_sentence_length` or `style_paragraph_length` to `"off"` in `[lint]`. [#844][#844]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.25.0 | 0.26.0 |
| @okfit/engine | dependency | updated | 0.37.0 | 0.38.0 |
| @okfit/profiles | dependency | updated | 0.22.0 | 0.23.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.29.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.36.0 | 0.37.0 |
| @okfit/profiles | dependency | updated | 0.21.0 | 0.22.0 |

## 0.29.0

### Breaking Changes

#### A profile from outside okfit is now part of a plugin

- A project declares plugins in its config, and a bundle chooses a profile of one of them. okfit no longer reads an `okfit-profile.toml`, a `[bundle.profile]` table or `[profiles]`. `okfit validate` reports each old form as `config-unknown-key` and says what to write.

- **Migration:** export the plugin from a module with `definePlugin` of `@okfit/sdk`, and change the config from

```toml
[bundle.profile]
path = "tools/recipes"
```

- to

```toml
[plugins.recipes]
path = "tools/recipes.js"

[bundle]
profile = "recipes/cookbook"
```

- Delete `[profiles] allow_code = true`. Write `load_plugins = false` at the top of the config in place of `[profiles] allow_code = false`. The old `false` still keeps every plugin off.
- Rename `[lint.software-project]` to `[lint.okfit]`. The codes `software-project/<name>` are now `okfit/<name>`.

#### Declaring a plugin runs its code

- `okfit trust`, `okfit untrust` and `OKFIT_TRUSTED_ROOTS` are gone. okfit runs the plugins a config declares, with your permissions, in a repository you just cloned too.

- **Migration:** remove these commands and the variable from your scripts. Read `[plugins]` before you run okfit in a repository you do not know, or set `load_plugins = false` in your user-level config. A mounted repository's plugins still run only when its `[checkouts.<name>]` says `trusted = true` or your project declares the same package at the same version. Outside any git repository, a config found in a directory above runs none, unless you name it with `--root` or `--config`.

#### `okfit context --format json` has a new shape

- `profile_source` is gone. `profile_plugin`, `profile_description` and `plugins` say which plugin the profile is from and what became of each plugin. The `origin` of a type or a tag is `plugin` where it was `profile`.

### Features

#### `okfit plugins install` downloads declared plugins

- A project with no `node_modules` can now use a plugin from npm. The command downloads each `package` in `[plugins.<name>]` at its exact `version` into okfit's own cache, and checks it against the registry's hash. It runs no script of the package and no plugin.

```bash
okfit plugins install
```

- It is the only command that downloads. A copy in `node_modules` comes first.
- It uses your own npm settings and credentials and never the project's `.npmrc`. Set `registry` in the plugin's table for another registry.
- A package that has `dependencies` is refused. Add it with your package manager.
- `--force` downloads again a package okfit already has, also one whose code crashes okfit.
- It exits `1` when a package could not be downloaded.

#### Plugins from files and packages

- A plugin can be a file of the project (`path`, a `.ts` file included) or an npm package (`package`, with an optional exact `version`), and a bundle can use several.
- `types` and `tags` in `[plugins.<name>]` bring definitions from a plugin whose profile the bundle did not choose, and `style = "<plugin>/<style>"` takes its writing style.
- A promise that a plugin leaves rejected does not cost you the report. It is one line on stderr, and the exit code stays the report's.
- New codes: `plugin-unloadable`, `plugin-contract-unsupported`, `plugin-not-loaded` and `plugin-definition-clash`. The `profile-*` codes about loading are gone.

### Bug Fixes

- `okfit bundles submit` and `okfit bundles settle` no longer take over the lock of a run that is still going on another host, such as a container that shares the checkout. The checkout is `busy` instead.

### Performance

- A path or URL in a config that ends in a very long run of slashes no longer holds okfit up. [#835][#835]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.24.0 | 0.25.0 |
| @okfit/engine | dependency | updated | 0.35.0 | 0.36.0 |
| @okfit/profiles | dependency | updated | 0.20.0 | 0.21.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835

## 0.28.0

### Features

- `okfit verify` records a digest of each code file a concept cites, and says which ones it could not record. When such a file changes later, `okfit validate` reports `resource-changed` at `info`.
- `okfit query list --code-changed` lists those concepts, `query get` names the changed files, `context --trust` counts them, and the pickers mark them `code changed`. `okfit verify --all` leaves them out, so nobody confirms unread code in bulk.
- `okfit verify <id>` shows what changed in the cited code and asks before it verifies the concept again. The picker shows the same patches beside the list. When that code changes after it was shown, nothing is written.
- A checkout okfit submits from that has work left over is reported as `checkout-unsettled` (`warn`): a move that did not finish, a pull request that needs a person, or a record okfit cannot read. The message names the command to run next. [#828][#828]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.45.0 | 0.45.1 |
| @effected/config-file | dependency | updated | 0.47.0 | 0.47.1 |
| @effected/env | dependency | updated | 0.16.0 | 0.16.1 |
| @effected/files | dependency | updated | 0.18.0 | 0.18.1 |
| @effected/git | dependency | updated | 0.51.0 | 0.51.1 |
| @effected/glob | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/jsonc | dependency | updated | 0.28.0 | 0.28.1 |
| @effected/kit | dependency | updated | 0.26.0 | 0.26.1 |
| @effected/markdown | dependency | updated | 0.46.0 | 0.46.1 |
| @effected/markdown-lint | dependency | updated | 0.6.0 | 0.6.1 |
| @effected/schemastore | dependency | updated | 0.39.0 | 0.39.1 |
| @effected/source | dependency | updated | 0.6.0 | 0.6.1 |
| @effected/toml | dependency | updated | 0.26.0 | 0.26.1 |
| @effected/walker | dependency | updated | 0.41.0 | 0.41.1 |
| @effected/yaml | dependency | updated | 0.36.0 | 0.36.1 |
| @okfit/core | dependency | updated | 0.23.0 | 0.24.0 |
| @okfit/engine | dependency | updated | 0.34.0 | 0.35.0 |
| @okfit/profiles | dependency | updated | 0.19.1 | 0.20.0 |

[#830][#830]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#828]: https://github.com/okfit-dev/okfit/pull/828

[#830]: https://github.com/okfit-dev/okfit/pull/830

## 0.27.0

### Features

- `okfit context` lists the Markdown rules that are on, with their settings.
- A name in `[lint.markdown]` or `[markdown.rules]` that is no rule is now `config-unknown-key`. A rule written by its number is told the name to use: `MD013 is written "line_length"`. [#827][#827]
- A project can mount another code repository and read the bundle it has at home, without adding a config to that bundle. It is validated by that repository's own config and is always read-only.
- `okfit validate` and `okfit lint` print a mounted code repository's bundle as one line with its counts, and its findings no longer decide the exit code. `--bundle <name>` lists them. One that cannot be read stops no command, and an id it shares with the project means the project's.
- A bundle that is not mounted says why, and `okfit bundles`, `okfit bundles add` and `okfit context` say why a checkout gives no bundle. [#818][#818]
- okfit reads git in a checkout of `kind = "path"` (the default) the way it reads it in the project's own repository. A working clone with ordinary settings, such as `commit.template` or `core.fsmonitor`, is now checked instead of refused, and no program its git config names is run. A checkout okfit manages keeps the strict rule, and so does `okfit sync --staged` in any checkout. [#820][#820]

### Bug Fixes

- `okfit bundles` no longer says `no commits yet` or `git config okfit cannot vouch for` about a checkout of `kind = "path"`, which is yours to configure. A managed checkout whose git config stops okfit from reading it now says `git state not read`.
- `okfit validate` over several bundles names each bundle by the same path in its heading and its count line. [#827][#827]
- A mounted bundle's config that does not load is reported at the severity your `[lint] bundle_config_invalid` sets, not always as an error.
- When a leftover local branch blocks `okfit bundles submit`, the message names it and gives the git commands to look at it, keep it and delete it. [#827][#827]

### Performance

- okfit starts about three times faster (`okfit --version` takes 0.15 s instead of 0.47 s), and `@okfit/cli` installs with no dependencies. The code it needs is inside the package, with its licence notices in `THIRD_PARTY_LICENSES.txt`.
- `okfit query get`, `query neighbors`, `verify` and `mv` find the bundle that holds an id by its file, so with several bundles mounted they no longer read them all to find it. [#827][#827]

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

## 0.26.0

### Breaking Changes

- Every command that reads a config stops looking for it at the root of the git repository it runs in. A config above the repository, such as `~/okfit.toml`, is no longer used from inside it, and a command run in a mounted checkout with no config no longer takes the config of the project around it. Outside a repository nothing changes. Migrate a config shared by several repositories to `$XDG_CONFIG_HOME/okfit/config.toml`, or name it with `--config`.
- `okfit init` in a repository that lies inside another project no longer prints the note that the new config shadows that project's, because it does not.
- A config that already has a top-level `markdown` or `overrides` key of the wrong shape (`markdown = "x"`) no longer loads, and every command that reads it reports a malformed config. It was an unknown key with a warning. Correct the key or rename it.
- The package exports `CLI_VERSION` alone, beside `main` at `@okfit/cli/main`. The command tree, the text renderers and the usage errors are internal: the interface is the command line, and the programs behind it and the schemas of its JSON output are in `@okfit/engine`. [#806][#806]
- A command that refuses a write now exits `64` instead of `3`; `3` is left for a file, the config or git that could not be read or written. This changes `okfit init` over a link or over an existing file, every refusal of `okfit verify` and `verify --revoke` (an alias, an unknown or changed concept, an identity `[actors].humans` does not list, an unknown status, a `generated.at` that is too late, nothing to revoke, frontmatter it cannot edit), and `okfit sync --publication` over a link or a malformed `x-okfit-renders` list. A `verify` over several bundles exits `64` when one of them refuses you. The messages are unchanged; a script that tests for `3` on these must test for `64`. [#789][#789]
- `okfit bundles submit` refuses to update a marked pull request, as `change-incomplete` with exit `64`, when the checkout lacks a part of what the pull request changes. It lists the files and prints a command to put them back and one to let them go.

### Features

- `sync`, `verify`, `verify --revoke`, `validate --fix`, `lint --fix`, `mv`, `new` and `init` refuse a mounted bundle whose own `okfit.toml` says `[bundle] access = "read"`, though the project mounts it read-write. `bundles submit` does not carry changes to it. The repository that holds the bundle is not stopped.
- A project cannot get round that by declaring a directory inside the bundle, or by a link or another letter case. From a bundle it declares around a read-only one, a command that would write a file of the inner bundle is refused and `bundles submit` leaves the change in place.
- The refusal and the `skipped bundle` note name the bundle's own `okfit.toml` when it made the bundle read-only, beside the checkout when both did.
- `okfit context` says what made each listed bundle read-only: `read_only_by` in JSON and a `read-only by:` line in text.
- With `@betterleaks/sdk` installed in your project, `okfit validate` and `okfit lint` report secrets in a bundle with `secret-detected`, an `error` by default, so a bundle that holds one now exits `1`. The rules are your `.config/betterleaks.toml` or `betterleaks.toml`, else Betterleaks's built-in ones.
- `secrets: not checked (<reason>)` on stderr says when a bundle was not checked, as when the SDK is not installed, or on macOS, where Betterleaks has no build yet. `--require-secrets` makes that exit `1`, for CI. [#782][#782]
- `okfit validate` and `okfit lint` report a concept id cited in a code span that has no file, once `cited_concept_missing` is set in `[lint]`. [#807][#807]
- `okfit context` says why a check cannot run: the text prints `check <id>: unavailable (<reason>)`, and the JSON entry in `checks` carries `reason`. No built-in check is unavailable today.
- The `source` of a finding, a check and a code in JSON output is documented as an open string. Its values today are `core.conformance`, `core.lint`, `profile`, `migrate` and `markdown`, and a script that reads the output must accept one it does not know. [#766][#766]
- `okfit init` run inside a declared checkout says so on stderr, naming the checkout and the config that declares it, as the other commands do. [#770][#770]
- `okfit context` says which required keys `okfit new` leaves to add by hand: `types[].pending` with `--format json`, and `; add by hand: sources` at the end of a type's `scaffold:` line.
- `okfit context --format json` has `profile_source.code_owner_note`. It says when the owner of the working directory was taken to be the user, because the platform reports no user id. It is `null` otherwise. [#811][#811]
- `okfit validate` reports `software-project/publication-drift` for a page rendered from a concept of another mounted bundle, when that concept's body changed since the page was stamped. `okfit sync --publication` clears the warning. [#811][#811]
- `okfit context` says when the project lies inside a checkout that another project declares: the `enclosing_checkout` key in JSON and an `inside checkout:` line in text, with the checkout's name, its access and the config that declares it. The JSON also lists every checkout that project mounts read-only.
- `okfit init` refuses (exit 64) inside a checkout that another project mounts read-only and that has no config yet. Pass `--root <dir>` to initialise it anyway. [#771][#771]
- `okfit lint --fix` applies the safe fixes of what it finds and reports what remains, with the exit code of what remains. `--dry-run` prints the plan and writes nothing. `--code` keeps to one code or to a namespace such as `markdown`.
- Over several bundles it fixes every writable one and says which it skipped. A verified concept that a fix changes is named, since a person has to verify it again. [#785][#785]
- `okfit lint` reports hard-wrapped paragraphs once `hard_wrapped_paragraph` is set in `[lint]`, in bundles and in the files of `[markdown] files`, and `--fix` joins the lines of those that have a safe fix. A verified concept whose lines are joined reads as changed until it is verified again. [#790][#790]
- `okfit validate` and `okfit lint` warn about invisible characters in a Markdown file with `markdown/no-invisible-characters`. A bundle that holds one gets a new warning; set `[lint.markdown] no_invisible_characters` to change its level. An `okfit-disable-file markdown/*` comment in a bundle that sets no Markdown levels can now draw `suppression-unused`, because one rule of the family is on. [#781][#781]
- `okfit sync --staged` looks for secrets in the staged Markdown files before it writes anything. One at `error` exits `1` with nothing stamped, so a pre-commit hook that runs it stops the commit. It needs `@betterleaks/sdk`; without it the run says secrets were not checked and goes on. [#784][#784]
- okfit runs markdownlint's 53 rules over every Markdown file of a bundle: concepts, `index.md`, `log.md` and the rest. Every rule is off until you set one in `[lint.markdown]`, such as `line_length = "warn"`, or all of them with `default = "warn"`. A finding has the code `markdown/<rule>`.
- `[markdown.rules.<rule>]` holds a rule's settings under markdownlint's own names, and `[overrides.<id>]` changes levels and settings for some of the files.
- markdownlint's comments, such as `<!-- markdownlint-disable-next-line MD013 -->`, are honoured. okfit reads no markdownlint config file.
- `okfit context` lists the check, as `check markdown: disabled-by-config` while every rule is off. [#778][#778]
- `okfit markdown import <path>` prints the `okfit.toml` tables that lint Markdown as a markdownlint or `markdownlint-cli2` options file does. A setting okfit has no equivalent of is named in a comment. It writes nothing, and never runs a `.cjs` or `.mjs` config.
- `okfit lint`, `validate` and `context` cover the project's own markdown rules (`[markdown.custom_rules.<id>]`). `okfit trust` shows their module and pins it beside the profiles, and each entry of its JSON `profiles` has a `kind`. [#806][#806]
- `okfit mv` rewrites references to the moved concept in the project's other writable bundles, and lists each one it left with the reason. Bundles that are not mounted get one note on stderr. Output for a project with one bundle is unchanged.
- A `[profiles] allow_code = true` in a user-level or system config is reported as `config-misplaced-key` on that file when a project config overrides it. Until now `okfit validate` said nothing. The setting still grants nothing there: put it in the project's `okfit.toml` or `okfit.local.toml`. This holds with `--config` too. [#774][#774]
- `okfit validate <file>` and `okfit lint <file>` report `path-hidden-character` when the path of a named file holds such a name. [#790][#790]
- `okfit validate` and `okfit lint` warn when a public `CLAUDE.md`, `AGENTS.md` or `README.md` names a concept of a bundle the config marks `private = true`, without repeating what it named. `okfit bundles` and `okfit context` show which checkouts and bundles are private. [#785][#785]
- `okfit validate` reports `profile-unloadable` when a profile's code module changed while it was loading, and `okfit context` gives `changed-while-loading` as the reason the code is held. [#790][#790]
- `okfit lint` also judges the Markdown files outside every bundle that `[markdown] files` in the project's config names, by the `markdown/*` rules. `--fix` fixes them, confined to the project root. A path or a glob of such files works as a target. Without the key every report is unchanged.
- `--require-secrets` with only such files in the run is a usage error, since they are not checked for secrets. [#789][#789]
- `okfit context` says what is checked in the project and what is not: a `security:` block in its text and a `security` object, the last key, in its JSON. Each bundle has its own line, with whether it is checked for secrets and why not. Every other key is as it was. [#790][#790]
- `okfit context` shows the sections a type's concepts hold: a `shape:` line under each type that declares a shape, and `types[].shape` with `--format json`
- `okfit new` starts a concept with the headings its type's shape requires, each left empty. Under `software-project` a new `Decision` holds Context, Decision, Alternatives rejected and Consequences. [#785][#785]
- A comment in a file suppresses a lint finding there: `<!-- okfit-disable-next-line broken-links -- why -->`, `okfit-disable` up to `okfit-enable`, or `okfit-disable-file`. Name one or more codes, or a namespace such as `markdown/*`. Conformance errors cannot be suppressed.
- `suppression-unused` reports a code in such a comment that suppressed nothing, and `suppression-invalid` a comment with no code or with one that cannot be suppressed. Both default to `warn`, set by `suppression_unused` and `suppression_invalid` in `[lint]`. [#780][#780]
- `okfit trust --format json` reports `pinned` for each profile. It is `false` for a profile outside the repository, which only a `--track` grant can cover and whose digest is not recorded [#807][#807]
- `okfit validate` in a repository that has no bundle and declares none says so and exits `0`, where it failed with exit `3`, so one CI job can run it everywhere. `--format json` prints a report with `bundles: []`. A declared bundle that is missing still fails, and so does a run that names a target, `--bundle`, `--document` or `--fix`. [#806][#806]
- `okfit sync --publication` restamps a render source written `name:path` in another mounted bundle. A source that is not mounted keeps its digest and gets a note on stderr. An undeclared, missing or non-concept source is exit `64`.
- `okfit bundles settle <checkout> --restore <topic>` puts back what the pull request changes and the files lack. It keeps every edit already there.
- `okfit bundles submit --confirm-removed` lets the listed changes leave the pull request. The outcome names every such file, as `removed` in JSON.
- `okfit bundles settle` finishes a checkout move an earlier run was stopped in, and lists the files whose edits it put back, as `put_back` in JSON. [#806][#806]
- Every command that resolves the bundle set, whether it reads or writes, prints one note on stderr when the project root lies inside a checkout that another config declares: that config's `access` does not apply there. Output on stdout and exit codes are unchanged.
- `okfit lint` and `okfit validate` report `style-sentence-length` and `style-avoid` in a bundle that selects a writing style with `[bundle] style`, for example `plain` of the software-project profile.
- `okfit context` prints what the selected style asks for, as a `style:` block and as `style` in JSON.
- `shape-section-words` is reported for a section with fewer words than its shape's `min_words`. [#806][#806]
- `okfit bundles submit --title` also renames the pull request it updates, with `title_kept` in JSON when GitHub did not confirm it
- An update that left the checkout as it is has a `remediation` in JSON: the settle that finishes the move, or, after a resolved conflict, that the submitted edits stay working changes until the pull request is merged
- `okfit bundles submit` names the commits when a marked pull request has nothing to push because its change was committed by hand, and how to take them back as edits
- `okfit bundles submit` names `okfit bundles settle <checkout> --drop <topic>` as the user's call when a marked pull request has nothing to push
- `okfit bundles settle` prints the topic a backup belongs to
- `okfit bundles submit` lists the generated files its settle step replaced (`settled.overwritten_generated`)

### Bug Fixes

- A bundle that is `invalid` because its own config cannot be read is listed as `read`, since that file may make it read-only.
- A `[bundles.<name>]` table whose bundle has an `okfit.toml` that cannot be read, or that is a directory or a FIFO, makes that bundle `invalid`. It no longer fails the whole set. [#790][#790]
- `okfit validate` and `okfit lint` report a `[lint.<namespace>]` table, or a key in one, that sets nothing: a misspelt code, or the table of a profile the bundle does not use. They also report the unknown keys of a config that only mounts bundles and has none of its own. Both were silent.
- The unknown keys of a config with no bundle of its own are a finding of the bundle set, so `validate`, `lint`, `stale`, `sync`, `graph`, `query list` and `context` print them under `project` when they run over the set. `sync` and `stale` count them in their exit code, as `validate` and `lint` do. A command that names one bundle with `--bundle` prints none.
- These are `config-unknown-key` warnings, so new ones can appear for a config that did not change. `[lint] config_unknown_key` sets their level. A project with `config_unknown_key = "error"` can start to fail on a typo that was silent, and `okfit bundles submit` can refuse an edit of a knowledge repository whose config is so set. [#766][#766]
- `okfit mv` refuses to run over an edit made since it read the file. It looks at the destination again just before the rename, and refuses or stops when it finds a file there.
- When a write fails part way, `okfit mv` names the files already written. [#766][#766]
- A FIFO, a socket or a device where okfit reads a file no longer hangs a command. At a `.md` path of a bundle it is the finding `walk-unreadable`; at the config file, or at an index `okfit sync` would write, the command ends with exit `3` and names the file. [#789][#789]
- The `verify` and `stale --verify` pickers skip a concept that changed or was removed since they showed it, verify the others and exit `0`.
- `okfit verify <id>` refuses, with exit `3`, a concept that changed while its prompt was on screen.
- `verify --all` and `--type` skip a concept that is edited while they run instead of overwriting the edit.
- `okfit validate` no longer reports a Publication's `name:path` render source as a `publication-orphan` error. The reference lints report it, as a warning by default, so `validate` can exit `0` where it failed before. In a bundle that declares no references, `reference_undeclared` in `[lint]` sets the severity. [#766][#766]
- `okfit mv` makes the destination's directories one at a time, each confined to the bundle. [#766][#766]
- An unknown word with a single dash, such as `-verbose`, is a usage error. It printed the version, because it holds a `v`.
- `--format json` output writes bidi, zero-width and other invisible characters as `\uXXXX` escapes in every command. Only `okfit trust` and `okfit untrust` did before. The parsed value is the same [#768][#768]
- Front matter with misplaced YAML, such as a first line indented further than the lines after it, is reported as `frontmatter-unparseable`. The indented line was dropped without a word before, so an indented `type` was reported as missing [#790][#790]
- `okfit new` refuses a name beside one that differs only in a final sigma, or in a sharp s written as `ss`. macOS takes each pair for one file [#807][#807]
- A failing command whose output is over 64 KB prints all of it to a pipe on macOS and Windows. `okfit lint --format json | jq` got a report cut off in the middle, because the process ended before the pipe had taken the rest. Exit codes are unchanged, and a reader that stops early (`| head -1`) ends the command quietly. [#790][#790]
- `okfit bundles settle` and `okfit bundles submit` no longer save another copy of a withdrawn or dropped change each time the move is refused. A run finds the patch that is already there by its content, so 99 refusals no longer block it for good [#807][#807]
- `okfit lint --bundle <name>` and `okfit validate --bundle <name>` give the same answer beside a bundle that cannot be read: to validate, both load the named bundle and the ones its references point into
- With `--bundle` and targets, both load another bundle only to say which one holds a target the named bundle does not, and pass over one that cannot be read
- `okfit lint` no longer reads each bundle twice to validate it
- `okfit graph` lists a repeated link between two bundles once
- `okfit query list` accepts `--type` and `--tag` names declared by different bundles of the run [#766][#766]
- `okfit bundles settle` no longer reports its own repair as someone else's commit after a push whose answer was lost, and it reports a failed check that only classic branch protection requires. [#789][#789]
- `okfit bundles settle` prints a `next:` command once per checkout when several outcomes share it, and one `--drop` command, before the others, for all invalid or untrusted entries and commits left behind by earlier updates, which settle only lets go together. The `next:` command of an update okfit could not finish names them too, since its entry cannot be dropped while one of them stays
- The `unresolved-conflict` and `unsettled` refusals of `okfit bundles submit` say what to do once [#766][#766]
- `okfit bundles settle --drop` also takes the topic of a commit left behind by an earlier update, and says when a dropped change could not be saved (`unsaved` in JSON) or was read from a commit okfit did not make (`from`)
- `okfit bundles settle` says that a backup left behind may hold edits that are not in the checkout, also when nothing is in flight
- A settle that refuses to move a checkout names, on stderr, the commits it would lose and how to go on
- `okfit bundles submit` names a conflict path it stopped waiting for because it leads out of the checkout (`settled.outside` in JSON) [#766][#766]
- A profile that several bundles of a set name and okfit does not know is warned about once, not once per bundle. [#807][#807]
- The `in-merge-queue` hint of `okfit bundles submit` says to submit again once the pull request leaves the queue, not once it merges [#766][#766]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.2.1 | 4.2.2 |
| @effected/cli-kit | dependency | updated | 0.42.3 | 0.45.0 |
| @effected/config-file | dependency | updated | 0.43.2 | 0.47.0 |
| @effected/env | dependency | updated | 0.15.1 | 0.16.0 |
| @effected/files | dependency | updated | 0.15.1 | 0.18.0 |
| @effected/git | dependency | updated | 0.49.4 | 0.51.0 |
| @effected/glob | dependency | updated | 0.27.1 | 0.28.0 |
| @effected/jsonc | dependency | updated | 0.27.0 | 0.28.0 |
| @effected/kit | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/markdown | dependency | updated | 0.43.0 | 0.46.0 |
| @effected/schemastore | dependency | updated | 0.38.2 | 0.39.0 |
| @effected/source | dependency | updated | 0.5.1 | 0.6.0 |
| @effected/toml | dependency | updated | 0.24.0 | 0.26.0 |
| @effected/walker | dependency | updated | 0.38.1 | 0.41.0 |
| @effected/yaml | dependency | updated | 0.34.2 | 0.36.0 |
| @okfit/core | dependency | updated | 0.21.0 | 0.22.0 |
| @okfit/engine | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/profiles | dependency | updated | 0.18.0 | 0.19.0 |
| effect | dependency | updated | 4.2.1 | 4.2.2 |
| @effected/markdown-lint | dependency | added | — | 0.6.0 |

[#768][#768]

### Maintenance

- Runs on Effect 4.2.2. `--help` shows a flag's default value, such as `(default: "human")` for `--format`. [#785][#785]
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

## 0.25.0

### Breaking Changes

#### Five lint codes are renamed, and their config keys moved

- `publication-drift`, `publication-orphan`, `project-missing`, `project-multiple` and `project-not-at-root` are now `software-project/publication-drift` and so on. They appear under the new names in `okfit validate`, `okfit lint` and their JSON, and the check id `publications` is now `software-project/publications` in the `checks` list of `okfit context`. There are no aliases. The `project-*` codes can now be configured like any other.

- Because these are now findings of the `software-project` profile, their JSON diagnostics carry `"source": "profile"` instead of `"core.lint"`, and an error among them counts in `summary.profile_errors` instead of `summary.lint_errors`. The exit code is still `1`.

- **Migration:** move `publication_drift` and `publication_orphan` from `[lint]` to `[lint.software-project]`, where a profile's codes are set with each hyphen written as an underscore. A key left under `[lint]` is ignored, and `okfit validate` warns `config-unknown-key` and names the new home.

```toml
[lint.software-project]
publication_drift = "off"
```

- Update scripts and JSON consumers that match on the old codes, the old check id, or the `source` of these findings.

#### Profile code runs only with your consent

- A profile that a project names by `path` or `package` can ship code. That code now runs only when the project's config says `[profiles] allow_code = true` and you have granted the repository on this machine with `okfit trust`. Cloning a repository that opts in no longer runs its code on your first `okfit validate`. The profile's manifest still applies, its code is never imported, and `okfit validate` reports one `profile-code-skipped` finding (info) that says why and what to run.

- `[profiles] allow_code` defaults to `false`, and `false` wins wherever it is written. A `false` in a user-level or system config holds profile code in every project on the machine; a `true` there grants nothing.

- An `okfit.local.toml` that git tracks grants nothing, because a clone would bring it. `--no-local` never lifts a refusal written there.

- A bundle in a declared checkout also needs `[checkouts.<name>] trusted = true` in the project's config, which defaults to `false`. A bundle in a nested repository that no checkout declares is held.

- The project's config must lie inside the working repository, and the repository's `.git`, the config file, the profile's manifest and its entry module must belong to you.

- Built-in profiles, and profiles without a code module, need none of this.

- **Migration:** set `[profiles] allow_code = true` in the project's own config, then run `okfit trust` once in the repository. In CI, where nobody can answer a prompt, set `OKFIT_TRUSTED_ROOTS` for the job to the absolute path of the checkout (several paths are separated by `:`, or `;` on Windows; `*` means every root). `okfit context` shows `profile_source.held` with the reason and the exact command or edit that lifts the hold.

### Features

#### `okfit trust` and `okfit untrust`

```bash
okfit trust --dry-run   # what would be granted, and the digest it would pin
okfit trust             # ask, then record the grant (the answer defaults to No)
okfit trust --list      # every grant on this machine
okfit untrust           # take this repository's grant back
```

- `okfit trust` reads each held profile's manifest and entry module as text, shows the files and the digest, and asks before it records anything. A bare Enter declines. The grant is pinned by default to the digest of the manifest and the entry module, so editing either holds the code again until you grant again. The pin does not cover files the entry module imports, and the prompt says so. `--track` follows later edits instead, `--yes` grants without asking, and with no terminal and no `--yes` the command refuses. `--foreign-owner` accepts a repository whose files another user owns. `okfit untrust` removes the grant, `--all` removes every grant and `--prune` removes the grants whose directory is gone. `okfit trust` needs `[profiles] allow_code = true` already set and never turns it on.

- Only a person grants. When the audience is an agent (`--agent`, `OKFIT_AUDIENCE=agent`, or detected), `okfit trust` exits `64` before it reads anything, whatever other flags it has, except `--list` and `--dry-run`. If you run it yourself in a shell where an agent host was detected, say so with `--human`.

- Exit codes: `0` done, `64` refused, `3` the grants file cannot be trusted, `1` another run holds its lock, `130` you declined. `--format json` prints a `TrustEnvelope`.

#### Profiles from a path or a package

- A bundle's `[bundle.profile]` can now be a table that names a profile by `path` (a directory holding `okfit-profile.toml`, inside the project) or `package` (an npm package of the project), with exactly one of the two. Only a project's config can name one. The profile's code is subject to the grant above.

```toml
[bundle.profile]
path = "tools/profile"

[profiles]
allow_code = true
```

#### `okfit new`

- `okfit new <type> --set name=value` makes one concept through its type's scaffold: the frontmatter, body and file name the bundle's config or profile declares. It never overwrites a file or writes through a link, and it lists the keys you still have to add by hand. `--dry-run` shows the file, and `--format json` prints the result. Run `okfit sync` afterwards.

#### `okfit init` and `okfit context`

- `okfit init` creates the directories the profile's layout names and writes `project.md` through the `Project` scaffold.
- `okfit context` and its JSON show where the profile came from (`profile_source`: origin, path, contract, code state, `held`, `grant`), the profile's codes and core's (`codes`), and each type's origin and scaffold, with a `scaffold:` line per type in the human output.
- A profile's own findings count in the JSON `summary` by severity: errors in `profile_errors`, warnings and info in `lint_warnings` and `lint_info`. [#691][#691]
- Every file okfit reads or writes under a bundle is now confined to the bundle root, so a symbolic link cannot lead a read or a write outside it. A file the CLI refuses because of a link is a skip with a reason (`symlinked` or `symlink-escape`), and is never written through the link.

#### Link refusals in `sync`, `verify` and `mv`

- `okfit sync` and `okfit verify` name a file that is, or sits under, a link that stays inside the bundle with a new `symlinked` sentence: the file was not read or written, and the person should sync or verify the file the link points to. A `symlinked` entry also appears in the JSON `skipped` list.
- A link that leaves the bundle or cannot be resolved is `symlink-escape`, in sync and now in verify too: `okfit verify` and `okfit verify --revoke` skip such a file with `skipped <id>: is, or sits under, a symbolic link that leaves the bundle, so okfit never writes through it`, and a single id that names one fails with `error: "<id>" is, or sits under, a symbolic link that leaves the bundle, so okfit never reads or writes through it`. Neither sends the person to a file the link points to. The JSON `skipped` list carries `symlink-escape`.
- `okfit sync --publication` on a Publication that is a link, or sits under one, exits 3 for a link in the bundle and for a link out of it, as verify does. Every other refusal of a Publication stays at 64.
- `okfit verify --revoke` with several ids skips a file a link reached part-way through, prints `skipped <id>: ...` on stderr, and writes the rest, where it used to stop after the first file without saying which. With a single id, the JSON output is the one result; with several, it is a list, whether or not one was skipped.
- `okfit mv` refuses a file it would have to write through a link, and a reserved name in any letter case. It checks the destination directory, and every directory above it, for a link before it creates any directory. It refuses to move a file that an in-bundle link names, listing the links one per line, because the move would leave each pointing at nothing; a dry run refuses too.
- `okfit sync` keeps the `##` sections of `log.md` whose heading is not a date, right after the dated group above them, where it used to drop them.

#### `okfit init` refuses to write through a link

- `okfit init` stops with a one-line error and exit code 3, writing nothing, when a file it would create is a link (a dangling one included, which it used to create the target of), or sits under a directory link that leaves the project or dangles. A bundle directory that is a link to another directory of the same project is still followed.

#### `okfit context --index-text`

- `--index-text` makes `okfit context` read the bundle's root `index.md` once, confined to the bundle, and return its text. With `--format json` the envelope gains `index_text` (the first 2,000,000 bytes), `index_bytes` (the real size) and, when the file exists but cannot be read, `index_unreadable: true`. The agent plugin's session hook uses it.

### Bug Fixes

- A dry-run `okfit sync` says `would write <id>` and `would migrate <id>` on its per-file lines, where it said `wrote` and `migrated`.
- A refusal whose message quotes a value taken from an argument or a file name now prints on one line, and `TargetResolutionError` no longer prints its class name.
- A link loop, or a dangling link whose text leads back to itself, at a path `okfit verify`, `okfit sync --publication` or `okfit mv` checks is refused as a link that leaves the bundle, where the check used to fail with the loop's error. `okfit init` refuses one above a file it would write, where it used to let it pass.
- A check that fails the same way for every document (git unreachable, a held `index.lock`) is printed once, on the first document, with `(and N more documents)`, instead of once per document. The fold happens after `okfit validate` narrows the report to the documents you asked about, so a run on one document still shows it the failure.
- With `--format json`, the `diagnostics` array is shorter for such a failure: the folded entry stands for every document, its `message` ends `(and N more documents)`, and the summary counts follow the folded list.
- The check run by `okfit init` after it scaffolds a bundle folds the same way. It was the one reporting path that printed them unfolded. [#687][#687]
- `okfit init` names the bundle in its checkout-boundary refusals the way the other commands do: its directory's name without line breaks, control characters, bidi controls or TAG characters. The name it shows is one that `--bundle` reaches. [#684][#684]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.42.0 | 0.42.3 |
| @effected/config-file | dependency | updated | 0.42.0 | 0.43.2 |
| @effected/git | dependency | updated | 0.48.0 | 0.49.4 |
| @effected/glob | dependency | updated | 0.27.0 | 0.27.1 |
| @effected/kit | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/markdown | dependency | updated | 0.41.0 | 0.43.0 |
| @effected/schemastore | dependency | updated | 0.37.4 | 0.38.2 |
| @effected/walker | dependency | updated | 0.38.0 | 0.38.1 |
| @effected/yaml | dependency | updated | 0.34.1 | 0.34.2 |
| @okfit/core | dependency | updated | 0.20.0 | 0.21.0 |
| @okfit/engine | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/profiles | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/files | dependency | added | — | 0.15.1 |

[#684][#684]

### Other

#### What is not closed

- A link swapped in after the last check of a write and before its rename can still redirect that rename in the cases the kit's confined write documents, and a directory swapped for a link above a file during a read can still redirect the read on macOS and Windows. Linux closes the second.
- `okfit mv` checks the destination's directories before it makes any and again after; a directory link swapped in between the two can still get empty directories created through it, outside the bundle. Nothing is written through it. The final rename acts on both the source and the destination path and is checked on the destination side only: a parent of the source swapped for a link after the confined write of the moved file is the same class of race.
- `okfit verify <id>` for a link that leaves the bundle still answers "no concept" with exit 64, because the target resolver every concept command shares rejects the id before verify runs. The `symlink-escape` message of a single id reaches you through the engine's API and through `okfit sync --publication`.
- `okfit init` checks its targets for a link and then writes them, as two steps: a link swapped in between the two, by another process on the same machine, can still redirect a write. A check that fails for a reason other than "nothing is there yet" refuses the init, so an error is never read as "no link".
- `okfit mv` refuses a link with exit 64, where verify and `sync --publication` exit 3. [#689][#689]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#684]: https://github.com/spencerbeggs/okfit/pull/684

[#687]: https://github.com/spencerbeggs/okfit/pull/687

[#689]: https://github.com/spencerbeggs/okfit/pull/689

[#691]: https://github.com/spencerbeggs/okfit/pull/691

## 0.24.0

### Features

- `okfit context --format json` returns `checks`, the checks the bundle's profile runs, each with its `id`, `source`, `scope`, `codes`, `kind`, `severity`, `status` (`implemented`, `planned`, `unavailable` or `disabled-by-config`) and `requires`, and `config_states`, each config file the command read as `committed` or `rejected`. A set with no bundle of its own, or an invalid bundle, returns `checks: []`.
- The human output of `okfit context` prints one `check <id>: <status>` line for each check that is not implemented, one `config rejected` line for each rejected config file, and `checks: <n> implemented`. [#671][#671]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.41.2 | 0.42.0 |
| @effected/config-file | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/env | dependency | updated | 0.15.0 | 0.15.1 |
| @effected/git | dependency | updated | 0.46.0 | 0.48.0 |
| @effected/glob | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.22.0 | 0.24.0 |
| @effected/markdown | dependency | updated | 0.39.0 | 0.41.0 |
| @effected/walker | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/yaml | dependency | updated | 0.34.0 | 0.34.1 |
| @okfit/core | dependency | updated | 0.19.7 | 0.20.0 |
| @okfit/engine | dependency | updated | 0.30.2 | 0.31.0 |
| @okfit/profiles | dependency | updated | 0.16.13 | 0.17.0 |

[#671][#671]

### Maintenance

- Failure messages keep what git printed on `@effected/git` 0.47, which no longer puts git's stderr on an error's `message`. A mount, settle or submit failure, a project-root git error, the JSON error envelope and the CLI, MCP and LSP failure lines read the error's output where the kit now offers it, so they say what they said before, scrubbed as before. [#671][#671]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#671]: https://github.com/spencerbeggs/okfit/pull/671

## 0.23.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.41.1 | 0.41.2 |
| @effected/git | dependency | updated | 0.45.0 | 0.46.0 |
| @effected/markdown | dependency | updated | 0.38.0 | 0.39.0 |
| @okfit/core | dependency | updated | 0.19.6 | 0.19.7 |
| @okfit/engine | dependency | updated | 0.30.1 | 0.30.2 |
| @okfit/profiles | dependency | updated | 0.16.12 | 0.16.13 |

[#652][#652]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#652]: https://github.com/spencerbeggs/okfit/pull/652

## 0.23.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.40.0 | 0.41.1 |
| @effected/config-file | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/git | dependency | updated | 0.44.0 | 0.45.0 |
| @effected/glob | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/schemastore | dependency | updated | 0.37.3 | 0.37.4 |
| @effected/walker | dependency | updated | 0.36.0 | 0.37.0 |
| @okfit/core | dependency | updated | 0.19.5 | 0.19.6 |
| @okfit/engine | dependency | updated | 0.30.0 | 0.30.1 |
| @okfit/profiles | dependency | updated | 0.16.11 | 0.16.12 |

[#645][#645]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#645]: https://github.com/spencerbeggs/okfit/pull/645

## 0.23.0

### Features

#### Export traces, metrics and logs over OTLP

- `okfit` exports its traces, metrics and logs over OTLP when the standard OpenTelemetry environment variables ask for it. There is no okfit config key and no flag.

- Set an endpoint, `OTEL_EXPORTER_OTLP_ENDPOINT` or a per-signal one such as `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, and name the exporter for each signal you want, for example `OTEL_TRACES_EXPORTER=otlp`. An endpoint alone exports nothing.

- `OTEL_EXPORTER_OTLP_HEADERS` carries a collector's key. `OTEL_SDK_DISABLED=true` turns export off.

- The service name is `okfit` and the service version is the CLI's own version.

- Spans are delivered when the run ends, including a run that exits `1` on findings or `3` on a failure.

- `OKFIT_TRACE_LEVEL` sets the trace level.

- A failed run's top span, `effected.cli_kit.CliRuntime.main`, which the kit opens around the whole run and which parents `Okfit.run`, records `error.type`, the error's tag or class name. The span's status holds the error's tag, see below.

#### What does not change

- With no endpoint set, the exporter is never loaded. A defect report's `in:` line now starts with `Okfit.run`.
- With a collector that is down, stdout and the exit code are unchanged.
- A variable the exporter cannot read, such as an endpoint that is not a URL, turns telemetry off for the run instead of failing it. stderr gets one line that names the variable and never its value, for example `okfit: telemetry is off: OTEL_EXPORTER_OTLP_ENDPOINT is not valid`, or `okfit: telemetry is off: the exporter could not start` when no variable is at fault. All three signals are off for that run.

#### What the export carries

- A span that fails exports the error's tag in its status and in an `exception` event, with no message, no cause chain and no stack frames, so a config file path or an install location in an error message does not leave the machine. The kit's `TelemetryRedaction.layer` does this around the exporter, and the program's own stderr is unchanged. A log line's own text is not rewritten: with `OTEL_LOGS_EXPORTER=otlp`, okfit's own log lines are exported, and some of them name paths. Read this before pointing okfit at a collector you do not own. The failure report the CLI prints on stderr is exported as a log record.

- okfit's own spans are named `Module.operation`. Their attributes hold counts, ids and the bundle name. Spans the kit's libraries emit are named `effected.*`, are not okfit's, and record no filesystem location: the git spans can carry a ref and a repository-relative file path.

- Individual span names and attributes are not a contract and may change between releases. The CLI's own spans were renamed to this form, for example `okfit/cli/printDiagnostics` is now `Cli.printDiagnostics`. [#618][#618]

### Bug Fixes

- `okfit validate --bundle <name>` no longer fails on a bundle that declares no references because another present bundle of the set cannot be loaded. The run loads the set only when a bundle it validates declares a reference.
- The message of a malformed TOML config ends with the parser's code and position, for example `malformed config <path>: toml parse failed: ExpectedTableHeaderClose at 1:8`, on stderr and in the JSON error envelope. The exit code is still `3`. [#638][#638]

### Refactoring

- `okfit validate` runs on the shared engine: one engine per run, with the project folder resolved once. `--document` hands the documents to that engine as open buffers, and the re-run after `--fix` validates again on it. Output, JSON and exit codes are unchanged for a set that loads.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.39.1 | 0.40.0 |
| @effected/config-file | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/git | dependency | updated | 0.43.0 | 0.44.0 |
| @effected/kit | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/schemastore | dependency | updated | 0.37.2 | 0.37.3 |
| @effected/source | dependency | updated | 0.5.0 | 0.5.1 |
| @okfit/core | dependency | updated | 0.19.4 | 0.19.5 |
| @okfit/engine | dependency | updated | 0.29.1 | 0.30.0 |
| @okfit/profiles | dependency | updated | 0.16.10 | 0.16.11 |

[#638][#638]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#618]: https://github.com/spencerbeggs/okfit/pull/618

[#638]: https://github.com/spencerbeggs/okfit/pull/638

## 0.22.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.2.0 | 4.2.1 |
| @effected/cli-kit | dependency | updated | 0.39.0 | 0.39.1 |
| @effected/kit | dependency | updated | 0.20.0 | 0.21.0 |
| @okfit/core | dependency | updated | 0.19.3 | 0.19.4 |
| @okfit/engine | dependency | updated | 0.29.0 | 0.29.1 |
| @okfit/profiles | dependency | updated | 0.16.10 | 0.16.10 |
| effect | dependency | updated | 4.2.0 | 4.2.1 |

[#616][#616]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#616]: https://github.com/spencerbeggs/okfit/pull/616

## 0.22.0

### Breaking Changes

#### `annotationDir` no longer takes a `Path` argument

- `annotationDir`, exported from the package entry, now takes `(cwd, bundleRoot, workspace)`. The trailing `path: Path.Path` argument is gone: the function resolves paths with the kit's `CliPath`. It returns the same value as before for the same inputs.

- **Migration:** drop the fourth argument.

```ts
// before
annotationDir(cwd, bundleRoot, workspace, path);
// after
annotationDir(cwd, bundleRoot, workspace);
```

- `@okfit/cli` is below 1.0, so this ships in a minor release. The CLI's command line is unaffected.

### Features

#### Commands act on every bundle they may write

- A command given no target now acts on every present bundle it may act on. `--bundle` narrows it to one.

- `okfit verify` verifies every bundle it may write, each in turn, and its picker groups candidates by bundle. Its confirm step lists each bundle it will write; on a short terminal that list scrolls (`u`/`d`) and yes is unavailable until its last line has been shown.

- `okfit stale --verify` re-verifies stale concepts across bundles.

- `okfit validate --fix` and `okfit validate --document` apply fixes and documents across bundles. `--document` picks the bundle that holds the file even when the file does not exist yet.

- `okfit query browse` browses concepts across bundles. A bundle that fails to load is reported and the rest are still browsed.

- `okfit sync --publication` finds the bundle that holds the publication.

- A read-only bundle is skipped with one note on stderr. When you name it, or it is the only candidate, the command refuses with exit code 64 before any picker opens. In text output, refusals go to stderr, never stdout; with `--format json` a refused bundle is an envelope on stdout.

- With `verify --type <Type>` over several bundles, a bundle whose config does not declare the type is skipped with `note: skipped bundle "<name>": type "<Type>" is not declared` on stderr (it has no JSON envelope), and the others are verified. It is exit code 64 only when no bundle declares the type; one bundle, or `--bundle`, keeps the one-bundle message and exit code.

#### Several-bundle JSON

- Over several bundles, `verify --format json` prints an array of envelopes, one per bundle, and `validate --fix --format json` fills `fixes.by_bundle`. A bundle whose write failed carries a refused envelope with reason `failed`, and one that could not be loaded carries reason `unreadable`. Output, JSON and exit codes for a single bundle are unchanged, with one intended change: a lone read-only bundle is refused before the picker opens, still exit code 64.

#### Invisible characters in the verify diff preview

- The verify drift preview shows invisible, bidirectional and control characters as `<U+XXXX>` markers, so a hidden change in a concept is visible before you confirm it. Escape sequences (`<U+001B>[31m`) and non-ASCII look-alike spaces (`<U+00A0>`) are shown as markers too.

### Bug Fixes

- A vertical tab, a form feed or U+0085 in a one-line field now prints as a space instead of passing through.
- Line-break runs in a one-line field collapse before the text is sanitized.
- Every branch of the failure report cleans the text it prints, a multi-line message line by line, so an escape sequence, a bidi override or a TAG character in a bundle's text never reaches the terminal. Untrusted text in verify and fix messages is cleaned with whitespace preserved.
- `verify` over a project with one bundle to act on and another that is not mounted prints what it did before: no not-mounted line, and a non-interactive bare `verify` is the usage error alone.
- `validate --fix` takes the several-bundle form by the bundles the run acts on, so a bundle that did not load is a `failed` entry in `fixes.by_bundle` instead of the run becoming a one-bundle run.
- `query browse` draws a neighbour in a bundle it does not browse dim, since Enter does nothing there. [#608][#608]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.38.0 | 0.39.0 |
| @effected/config-file | dependency | updated | 0.38.0 | 0.39.0 |
| @effected/git | dependency | updated | 0.42.0 | 0.43.0 |
| @effected/kit | dependency | updated | 0.19.0 | 0.20.0 |
| @effected/markdown | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/schemastore | dependency | updated | 0.37.1 | 0.37.2 |
| @effected/yaml | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/core | dependency | updated | 0.19.2 | 0.19.3 |
| @okfit/engine | dependency | updated | 0.28.0 | 0.29.0 |
| @okfit/profiles | dependency | updated | 0.16.9 | 0.16.10 |

[#608][#608]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#608]: https://github.com/spencerbeggs/okfit/pull/608

## 0.21.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/config-file | dependency | updated | 0.37.0 | 0.38.0 |
| @effected/git | dependency | updated | 0.41.0 | 0.42.0 |
| @effected/kit | dependency | updated | 0.18.0 | 0.19.0 |
| @effected/schemastore | dependency | updated | 0.37.0 | 0.37.1 |
| @effected/walker | dependency | updated | 0.35.0 | 0.36.0 |
| @okfit/core | dependency | updated | 0.19.1 | 0.19.2 |
| @okfit/engine | dependency | updated | 0.27.1 | 0.28.0 |
| @okfit/profiles | dependency | updated | 0.16.8 | 0.16.9 |
| @effected/commands | devDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/workspaces | devDependency | updated | ^0.51.0 | ^0.51.1 |

### Maintenance

- Text from a file drawn on one terminal line is cleaned by the kit's `UntrustedText.line`, word by word, so the spaces between words stay [#588][#588]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#588]: https://github.com/spencerbeggs/okfit/pull/588

## 0.21.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/config-file | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/env | dependency | updated | 0.14.0 | 0.15.0 |
| @effected/git | dependency | updated | 0.40.0 | 0.41.0 |
| @effected/glob | dependency | updated | 0.24.0 | 0.25.0 |
| @effected/jsonc | dependency | updated | 0.26.0 | 0.27.0 |
| @effected/kit | dependency | updated | 0.17.0 | 0.18.0 |
| @effected/markdown | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/schemastore | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/toml | dependency | updated | 0.23.0 | 0.24.0 |
| @effected/walker | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/yaml | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/core | dependency | updated | 0.19.0 | 0.19.1 |
| @okfit/engine | dependency | updated | 0.27.0 | 0.27.1 |
| @okfit/profiles | dependency | updated | 0.16.7 | 0.16.8 |

[#586][#586]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#586]: https://github.com/spencerbeggs/okfit/pull/586

## 0.21.1

### Bug Fixes

- The `path` of each bundle in the JSON output of `validate`, `stale`, `query`, `sync` and `graph` is relative to the project and joined with forward slashes on Windows, where the shared builder had returned `../C:\proj\okf` [#584][#584]

### Refactoring

- The `graph`, `query`, `stale` and `sync` commands now build their bundle-set output with the engine's shared helpers. Command output is unchanged.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.26.0 | 0.27.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#584]: https://github.com/spencerbeggs/okfit/pull/584

## 0.21.0

### Features

#### `okfit bundles settle`

```bash
okfit bundles settle [<checkout>...] [--check] [--remote-only] [--drop <topic|'#n'>] [--format json]
```

- Follows the pull requests `okfit bundles submit` opened for writable checkouts. It lands a merged one into the checkout, withdraws a closed one (the change is saved as a patch under the checkout's git directory), moves the checkout onto the new base with conflict markers for a real conflict, marks an entry whose required check failed (the checkout is not moved), and asks for auto-merge again when it was dropped. A checkout with nothing in flight makes no network call. The token comes from `GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`.

- `--check` reads only: nothing is pushed, requested or written.

- `--remote-only` never changes the checkout's files, index, `HEAD` or branches (it is what the plugin's background monitor runs). Work that needs the checkout is reported `needs-foreground`.

- `--drop <topic>` forgets an in-flight entry of exactly one named checkout and leaves its pull request open. For an entry whose topic is not valid, use its position in the record, quoted: `--drop '#2'`. An entry with a local commit has its change saved as a patch first. Repeat `--drop` for more than one entry.

- `--format json` prints a document with schema id `okfit.bundles.settle/1`. Each outcome carries `next`, what to do next: `submit`, `drop`, `settle` or `none`. The human output prints the matching command.

- `--check` with `--remote-only`, `--drop` with either, `--drop` without exactly one checkout, and a `--drop` value that is neither a topic nor a `'#<n>'` position are usage errors.

- Exit codes: `0` for landed, repaired, requeued, waiting, withdrawn, needs-foreground, dropped, busy or nothing in flight; `1` for a `needs-resolution` entry or a failed step; `64` for a refused request, which wins over `1`; `3` for a config that cannot be read.

- A `needs-resolution` entry whose `next` is `submit` is fixed by editing the files it names, removing the conflict markers, and running `okfit bundles submit <checkout> --topic <the same topic> --title "<text>"`, which updates the same pull request. One whose `next` is `drop` (a cap, a commit okfit did not push, an update whose checkout move keeps failing) cannot be fixed by a submit: forget it with `--drop`.

#### `okfit bundles submit`

- Lands merged and withdraws closed pull requests of the checkout before it submits, and reports what it did under the submit line and as `settled` in the JSON (landed and withdrawn pull requests, saved patches, edits saved to be checked, conflict markers).
- Prints the new `updated` outcome, for a pull request that settle had marked and submit updated.
- Reports a `held` change with the topic to resolve when it waits behind a `needs-resolution` entry.
- Reports six new refusal codes, each exit `64`: `busy`, `unsettled`, `unresolved-conflict`, `foreign-commit`, `in-merge-queue` and `pull-request-not-open`.

#### Locks

- `bundles settle` and `bundles submit` now take over a checkout lock whose owning process is gone, instead of reporting the checkout `busy` until the lock ages out. A lock held by a running process is still `busy`. [#572][#572]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/cli-kit | dependency | updated | 0.34.1 | 0.36.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/env | dependency | updated | 0.12.0 | 0.14.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/schemastore | dependency | updated | 0.35.1 | 0.36.0 |
| @effected/toml | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/yaml | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/core | dependency | updated | 0.18.0 | 0.19.0 |
| @okfit/engine | dependency | updated | 0.25.1 | 0.26.0 |
| @okfit/profiles | dependency | updated | 0.16.5 | 0.16.7 |
| effect | dependency | updated | 4.1.7 | 4.2.0 |

[#572][#572]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#572]: https://github.com/spencerbeggs/okfit/pull/572

## 0.20.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.7 | 4.2.0 |
| @effected/cli-kit | dependency | updated | 0.34.1 | 0.35.0 |
| @effected/config-file | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/env | dependency | updated | 0.12.0 | 0.13.0 |
| @effected/git | dependency | updated | 0.39.0 | 0.40.0 |
| @effected/glob | dependency | updated | 0.23.2 | 0.24.0 |
| @effected/jsonc | dependency | updated | 0.25.0 | 0.26.0 |
| @effected/kit | dependency | updated | 0.16.0 | 0.17.0 |
| @effected/markdown | dependency | updated | 0.35.0 | 0.36.0 |
| @effected/schemastore | dependency | updated | 0.35.1 | 0.36.0 |
| @effected/toml | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/yaml | dependency | updated | 0.31.0 | 0.32.0 |
| @okfit/core | dependency | updated | 0.18.0 | 0.18.1 |
| @okfit/engine | dependency | updated | 0.25.1 | 0.25.2 |
| @okfit/profiles | dependency | updated | 0.16.5 | 0.16.6 |
| effect | dependency | updated | 4.1.7 | 4.2.0 |

## 0.20.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.17.1 | 0.18.0 |
| @okfit/engine | dependency | updated | 0.25.0 | 0.25.1 |
| @okfit/profiles | dependency | updated | 0.16.4 | 0.16.5 |

## 0.20.0

### Features

- `okfit bundles submit --json` reports `not_carried` (changed paths outside the bundle roots okfit may write), `checkout_kept_by` with a `remediation` (paths that kept the checkout from moving), `already_on` (the followed branch already holds the checkout's edits) and `overwritten_generated` (generated files whose local content a move replaced)
- The human output names the same paths and says what to discard

### Bug Fixes

- The `Okfit-Consumer` trailer on a submitted commit appears only for a public consumer repository

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.24.1 | 0.25.0 |
| @okfit/profiles | dependency | updated | 0.16.3 | 0.16.4 |

## 0.19.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.34.0 | 0.34.1 |
| @effected/config-file | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/git | dependency | updated | 0.36.0 | 0.37.0 |
| @effected/kit | dependency | updated | 0.15.0 | 0.16.0 |
| @effected/markdown | dependency | updated | 0.34.0 | 0.35.0 |
| @effected/schemastore | dependency | updated | 0.35.0 | 0.35.1 |
| @effected/toml | dependency | updated | 0.21.0 | 0.22.0 |
| @okfit/core | dependency | updated | 0.17.0 | 0.17.1 |
| @okfit/engine | dependency | updated | 0.24.0 | 0.24.1 |
| @okfit/profiles | dependency | updated | 0.16.2 | 0.16.3 |

## 0.19.0

### Features

- Part of [#443][#443]; delivers [#452][#452], [#445][#445] and [#446][#446].

#### Bundle sets

- A config can now describe several bundles (see the new `bundle_set`, `bundles`, `checkouts` and `references` keys in `@okfit/core`). `validate`, `lint`, `graph`, `context`, `query`, `stale`, `sync`, `verify` and `mv` run over every present bundle, each by its own config and profile, and print each under a `bundle <name> (<path>)` heading. A bundle that is not mounted prints `bundle <name> (<path>): not mounted` and never changes the exit code. With one bundle the output is what a single-bundle project always printed.

- `--bundle <name>` runs a command on one bundle.

- `--no-local` ignores the git-ignored local config file, so the result is what CI sees. Every config-reading command takes both flags.

- `--verbose` prints each loaded config file with its tier on stderr (`config <tier> <path>`). `verify`, `mv` and `stale` take it now, like the other config-reading commands.

- `graph` adds the edges that cross bundles, as comments in Mermaid and DOT output.

- `query get` and `query neighbors` find the bundle that holds an id or path.

- `sync` skips a read-only bundle with a stderr note and does not fail the run. An `invalid` bundle (its config does not parse, or its path or config goes through a link stored in a declared checkout that leaves it) is named on stderr with its finding, and `sync` exits with the code that finding gives; `--format json` carries that code in `exit_code`.

- One rule holds every checkout: a symbolic link that physically lives inside a declared checkout may not lead outside that checkout, and a symbolic link that lives anywhere else belongs to the consumer and is followed. It applies whichever table names the path and however it is spelled, the project's own `[bundle]` included, and, relative to the project root in use, okfit's writers (`sync`, `verify`, `mv`, `validate --fix`, `init`) never write into a bundle a `read` checkout contains, whoever names it. The boundary and access are judged from the project root okfit runs against: a `--root`, `--config` or working directory inside a checkout makes that directory the project. A read-only refusal names the checkouts whose access made it read-only.

- `init` places every path it would stat or write by the same rule: one that goes through a checkout's link out, or a bundle directory inside a `read` checkout, is refused with exit 64 and nothing is written.

- The set's own findings (a checkout whose root config does not parse or cannot be read, a discovery pattern that does not compile, a nested checkout whose path leaves its outer one) are printed by every command that runs over the set, under a `project` heading, and carried in its JSON as `diagnostics` with no `bundle`; `sync` and `stale` exit by their severity, as `validate` does, and `graph`, `query list` and `context` keep their exit code. `context` reports an invalid own bundle with no `bundle_root`, `index_path` or index.

- `init` fails on a config or local file it cannot read exactly as `validate` does, before writing anything.

- A checkout whose directory is the project root or contains it is refused with exit 64. A directory a checkout makes unreadable makes only that bundle or checkout `invalid`; the command goes on.

- `stale`, `graph`, `query list` and `context` with `--bundle` naming an `invalid` bundle print its finding and exit with the code its severity gives, as `validate` and `sync` do. A named bundle that is only not mounted keeps exit 0.

- `context` lists the declared bundles with their `description` and `purpose`.

- `init` adds the local config files to `.gitignore` and prints `Created .gitignore ...` or `Updated .gitignore ...`. It warns on stderr and goes on when the file is a link, a directory or cannot be written.

#### Local config file

- `okfit.local.toml` (or `.okfit.local.toml`, `.config/okfit.local.toml`) beside the winning project config is folded over it, so a private bundle can be declared without committing its name or path. A local file that cannot be read is exit 3; one that does not decode is a config error. `config-local-tracked` warns when git tracks it.

#### JSON output

- Envelopes gain optional `bundles` (`name`, `path`, `access`, `state`, `declared_in`, `concepts`, `okf_version`, `profile`) and `config_sources` (`path`, `tier`) keys, and each diagnostic gains `bundle`. `stale` items and `query` concepts and neighbours carry `bundle`, `graph` adds `cross_edges` and `sync` adds `by_bundle`. With several bundles `root` is the project root and `okf_version` is `null`. `sync`'s top-level `generated`, `index` and `log` describe the project's own bundle when it is in the run.

#### Exit 64

- The usage-error exit (64) now also covers: an unknown `--bundle` (the message lists the declared bundles); a write (`sync` naming it, `verify`, `mv`, `validate --fix`) that names a read-only bundle or a file in one, refused before anything changes; a bundle set that cannot exist, naming the clashing declarations (two bundles with one name or directory, or one bundle inside another); `--bundle` disagreeing with a target that lies in another bundle; and a command that acts on one bundle (`validate --fix`, `--document`, `stale --verify`, batch `verify`, the interactive picker, `query browse`, `sync --publication`) when several are present and `--bundle` was not given.
- Part of [#443][#443]; delivers [#447][#447].

#### okfit bundles

- `okfit bundles` lists the checkouts a project declares and where each stands, and changes nothing; it stays offline unless `--fetch` is given. Three subcommands act on them:

- `okfit bundles mount [name...]` makes managed checkouts present (a submodule add or init, or a clone git ignores). A submodule already there stays at its pinned commit.

- `okfit bundles update [name...]` fast-forwards managed checkouts and stages a submodule's new pin. okfit never commits.

- `okfit bundles add <repo>` declares a checkout (`--name`, `--path`, `--kind`, `--url`, `--branch`, `--bundles`, `--access`, `--purpose`, `--local`, `--no-mount`) and mounts it. It writes the project config, or the git-ignored `okfit.local.toml` with `--local`, under a lock file, and refuses a `--url` that carries a credential for the project config.

- Only `kind = "submodule"` or `"clone"` checkouts are managed. A skipped checkout is a note and exits `0`, as does one whose remote refuses access (`unavailable`). Exit `1` is a git failure or a config that cannot be locked or written, `3` an unreadable config, and `64` a usage or config error, including a set that cannot be resolved after a write and a `mount`, `update` or named list that meets a checkout that can never be mounted as declared (an `invalid` row; every other checkout is still processed and every row still prints). `--format json` prints `BundlesEnvelope`, or `BundlesAddEnvelope` for `add`.

#### Starting a knowledge repository

- `okfit init --knowledge-repo` scaffolds the root config of a repository that holds several bundles and none of its own.
- `okfit init --add-bundle <name>` adds a bundle to a knowledge repository.
- `init` refuses to start inside an existing project unless the target is its own git repository, in which case it proceeds and says the new config shadows the one above.

#### Context

- `okfit context` lists the declared checkouts (`checkouts` in JSON; omitted when none are declared).

### Bug Fixes

- `okfit context --format json`: `bundle_root` and `index_path` can now be `null`, with `index_exists` `false` and `profile`, `profile_requested` and `trust` `null`. This is only so for a config that declares a bundle set with no bundle of its own; the text output then says so and lists the bundles. A typed consumer of the envelope must accept `null`.
- A file that is not valid UTF-8 prints `error: <path> is not valid UTF-8, so it was not read as text and was not changed` and exits 3.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.33.0 | 0.34.0 |
| @effected/config-file | dependency | updated | 0.31.1 | 0.34.0 |
| @effected/git | dependency | updated | 0.34.0 | 0.36.0 |
| @effected/kit | dependency | updated | 0.14.0 | 0.15.0 |
| @effected/markdown | dependency | updated | 0.32.0 | 0.34.0 |
| @effected/schemastore | dependency | updated | 0.33.2 | 0.35.0 |
| @effected/toml | dependency | updated | 0.20.0 | 0.21.0 |
| @effected/walker | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/core | dependency | updated | 0.16.0 | 0.17.0 |
| @okfit/engine | dependency | updated | 0.23.0 | 0.24.0 |
| @okfit/profiles | dependency | updated | 0.16.1 | 0.16.2 |

[#443]: https://github.com/spencerbeggs/okfit/issues/443

[#445]: https://github.com/spencerbeggs/okfit/issues/445

[#446]: https://github.com/spencerbeggs/okfit/issues/446

[#447]: https://github.com/spencerbeggs/okfit/issues/447

[#452]: https://github.com/spencerbeggs/okfit/issues/452

## 0.18.1

### Features

- `okfit sync` prints one warning on stderr when a `generated.at`, or a changed concept's commit date, is more than the tolerance ahead of the clock. Sync keeps acting and the exit code is unchanged; under `--format json` the envelope's `clock_behind` key carries it and stderr stays empty (#509)
- The interactive confirm screen of `okfit sync` shows that warning below the plan, so a cancel still shows it and it is not printed again after the writes (#509)

### Bug Fixes

- An `okfit verify` refusal that quotes a frontmatter value or an argument now prints it on one line, and the nothing-to-revoke refusal no longer prints its class name (#511)
- A malformed `okfit verify --at` is now a usage error with exit code 64 (it was 3) and names the expected form; it is checked before the config is read (only an explicit `--config` that does not exist is checked first, exit 3) (#513). Scripts that treated exit 3 as the signal for a bad `--at` should check for 64 instead.
- `okfit sync --since` refuses an impossible calendar date such as `2026-02-30` with exit code 64. It used to accept one and silently act as a later floor.
- `--stable` and `--draft` accept one concept named more than once (#514)
- Every `okfit verify` skip line names a next step (#517)
- The future-stamp advice says to run `okfit sync`, which re-stamps it to now (commit any edits to it first) (#515)
- The `not tracked by git` and `has uncommitted changes` skip lines of `okfit sync` name a next step
- `okfit query get` prints `staleness:` in place of `stale:`, and `okfit query list` marks a malformed `stale_after` with `,malformed-stale_after`, so a malformed value no longer reads as fresh (#464)
- `okfit validate --fix` refuses a fix that would write outside the bundle or over a file that changed since it was planned, and names the files already written when a write fails part-way
- `okfit sync` explains a skipped `index.md` that cannot be parsed (`index-unparseable`) and one that changed while it was read (`changed-during-read`), each with the next step
- `okfit verify` batch output explains a file skipped because it changed while the bundle was read
- `okfit sync --publication` says a Publication or render source changed while it was read, with no list hint, instead of reporting it missing
- `okfit mv` explains that it refused because files changed during the load, and that nothing was moved
- `okfit query get`, `query neighbors` and `okfit verify <id>` say a concept "changed while it was read; try again" instead of reporting it missing
- `--format` on `validate`, `context`, `lint`, `stale`, `mv`, `sync`, `verify` and `query list`, `get` and `neighbors` is now a scoped global setting. Its values and defaults are unchanged, and it now appears under GLOBAL FLAGS in those commands' help.
- A usage error caught while parsing arguments under `--format json` prints the same JSON envelope with exit code 64, rendered through `@effected/cli-kit`.
- `--format json` on a command that has no `--format` flag, such as `okfit init` or the bare `okfit query` group, no longer prints a JSON envelope. `okfit graph` keeps its own `--format`.

### Tests

- The migration summary's fallback, which counts no refusals when its plan fails, is now covered (#506)

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.5 | 4.1.7 |
| @effected/cli-kit | dependency | updated | 0.30.1 | 0.33.0 |
| @effected/config-file | dependency | updated | 0.29.0 | 0.31.1 |
| @effected/markdown | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/schemastore | dependency | updated | 0.33.1 | 0.33.2 |
| @effected/walker | dependency | updated | 0.30.0 | 0.32.0 |
| @effected/yaml | dependency | updated | 0.30.0 | 0.31.0 |
| @okfit/core | dependency | updated | 0.15.0 | 0.16.0 |
| @okfit/engine | dependency | updated | 0.22.0 | 0.23.0 |
| @okfit/profiles | dependency | updated | 0.16.0 | 0.16.1 |
| effect | dependency | updated | 4.1.5 | 4.1.7 |

## 0.18.0

### Breaking Changes

- Trust tiers, `--unverified` and the `verify` skip rule now follow OKF 0.3 §5.3. Only verification events dated at or after a concept's last change count, so concepts you changed after verifying them now report a lower tier, show up under `--unverified`, and are picked up again by `okfit verify --all`, `--type` and the batch commands. `okfit verify --at <time>` earlier than the concept's `generated.at` is refused with exit code 3. Re-run `okfit verify` on concepts that now warn.

- okfit's own frontmatter keys now carry the `x-okfit-` prefix: `integrity` is `x-okfit-integrity`, and the built-in `software-project` profile fields are prefixed the same way.

- `okfit sync` moves an old bundle: it renames the old keys in place and reports the concepts as migrated. A concept it cannot stamp is still renamed and listed as skipped with a note that its keys were renamed. Two new skip reasons are printed: a concept with both spellings of a key, and a key that cannot be renamed in place (flow style, an alias or a `<<` merge in the old integrity block, a duplicated key or an explicit `?` key).

- `okfit verify` and `okfit validate … --fix` refuse a concept that still carries the old `integrity` block and say to run `okfit sync` first.

- Until a plain `okfit sync` runs, okfit does not see the old block: earlier verifications report as no longer current (`verified-drift`), and a `software-project` bundle reports `required-key-missing` for the prefixed fields. Renaming a profile key changes the content digest, so a verified concept that carries one needs `okfit verify` again.

- The pre-commit hook's `sync --staged` migrates only the concepts being committed, so run a plain `okfit sync` once per bundle. On `--staged`, a rename that is the only write to a concept restages the whole file, so the first commit that touches an unmigrated concept also commits any unstaged edits to it; run a plain `okfit sync` and commit the key move on its own before other work.

- A project config that names a built-in field by its bare name, in a `[types.<T>.fields.<k>]` table or in that type's `required` list, keeps `<k>` unrenamed for that type. Update the config by hand, then run `okfit sync` to rename the key.

- The derived `integrity: current|drifted|none` signal keeps its name.

### Features

- `okfit validate --target` counts refused fixes apart in its summary.
- `okfit validate` points at `okfit sync` when a bundle uses old key names.
- `okfit verify` prints a `skipped` line for each concept a batch or id list skips because its `generated.at` is later than the verification time.
- The `okfit verify` and `okfit stale --verify` pickers print one `left out` line naming the concepts they leave out, and "nothing to verify now" when that leaves nothing.
- `okfit sync` prints the re-stamp it skipped, and why.
- Under `--format json`, a flag the parser rejects prints one JSON error envelope on stdout with `exit_code` 64. Help still goes to stderr, and stdout stays empty without `--format json`.
- `okfit validate --target 0.3 --fix` now covers root-relative links in every Markdown file of the bundle. It lists one refusal line per cause when it holds the version change back: a link that still resolves only from the bundle root, an Attested Computation that would lose its computation, or a Markdown file that cannot be read.
- A malformed config error names the failing key and the reason.
- `okfit verify --at` with a time more than 5 minutes later than now is a usage error (exit `64`), also under `--dry-run`. It is refused before a picker opens or anything is written.
- A `skipped` line for a concept that is not current or has an unknown status now names what to do next.
- The pickers print one `left out` line per concept, with the next step, instead of one line listing them all.
- `okfit verify` with several targets skips a concept with an unknown status and verifies the rest. It used to fail the whole list.
- `okfit validate --target 0.3 --fix` prints one line per changed file naming its fixes, also under `--dry-run`.
- New export `notCurrentReason`.
- `okfit validate` and `okfit lint` report `resource-outside-project`; JSON envelopes may carry `okf_version: null`.
- `okfit query list` accepts `--status unknown` and `--current`; `okfit query get` shows the replacement of a deprecated concept and its `raw_status`.
- `okfit stale` lists unreadable `stale_after` values, and `--verify` never offers one.
- `okfit init` writes the bundle `title` and `description`, and `--version` reports `okf 0.3`.

#### `okfit validate --target 0.3`

- `okfit validate --target 0.3` reports what in a bundle reads differently under OKF 0.3, and `--fix` applies the safe fixes: declaring `okf_version`, and rooting a bare reference that resolves only from the bundle root.

```bash
okfit validate --target 0.3                    # report findings
okfit validate --target 0.3 --fix --dry-run    # show what would change
okfit validate --target 0.3 --fix              # apply, then report what remains
okfit validate --target 0.3 --fix --only root-relative-path okf/notes/a.md
```

- `--target` accepts only `0.3`.
- `--fix` requires `--target` and cannot be combined with `--document`.
- `--only okf-version|root-relative-path` (repeatable) narrows the fixes by kind and requires `--fix`.
- `--dry-run` writes nothing and requires `--fix`.
- Positional targets narrow both the report and the fixes.
- A refused flag combination exits with code 64 (and prints the error envelope under `--format json`).
- Findings never change the exit code. The human output adds a line such as `OKF 0.3: 4 finding(s), 3 fixable with --fix`, and migration findings are left out of the error, warning and info counts.
- Every edit is planned before any file is written, so a failure while planning writes nothing. A fix that cannot be applied safely is refused on its own, listed with its reason, and the other fixes still apply; a root index whose frontmatter does not parse gets its version fix refused this way. `Integrity drifted` lists each edited concept whose okfit verification integrity was current before the edit, and each edited concept whose recorded body digest could not be re-recorded; re-verify them with `okfit verify`.
- With `--format json`, the report gains `target`, `fixes` and a `fix` field on fixable diagnostics, and `summary.migration_findings` is a new always-present count (`0` without a target).
- `okfit validate` and `okfit lint` report the new `verified-before-change` lint, which names the verifier, the verification time and the later change.
- The `verify` confirm prompt explains a verification made before the last change.
- Help text for `--all`, `--type`, `--at` and `--unverified` describes the current-verification rule.

### Bug Fixes

- A malformed config error lists every bad key, not only the first.
- The stale-version warning names the config file.
- `okfit mv` keeps a UTF-8 byte-order mark. It also re-records a body digest that matched before the move, so the next `okfit sync` keeps `generated.at`.
- The `okfit mv` help text and drift line no longer say that every rewritten file needs a human to re-verify it.
- `okfit verify` refuses a concept with an out-of-vocabulary status (exit 3) unless `--stable` or `--draft` is passed, and refuses before the re-verify prompt.
- `okfit mv` works on a bundle that has non-concept markdown such as a `README.md`.
- The `okfit stale` stderr summary appends `, K malformed` when any `stale_after` value is unreadable; `staleSummary` takes an optional fourth argument for it.
- `okfit init` no longer writes root `title` and `description` into a bundle that declares OKF 0.2 or earlier (#468).
- `verify --at` accepts a date (`YYYY-MM-DD`, read as midnight UTC) as well as a timestamp with an explicit offset, and its help text says so.
- `validate` and `lint` no longer exit 2 for a bundle that holds a README, which is now skipped with a warning. A bundle whose only errors were `family-invalid` on spec-defined values now exits 0.
- `query --format json` may report a `status` of `unknown` for a concept whose status is outside the known vocabulary.
- A concept file that is a symbolic link resolving outside the bundle is no longer loaded or verifiable.
- `sync` keeps the root `index.md` frontmatter.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/glob | dependency | updated | 0.23.0 | 0.23.1 |
| @effected/markdown | dependency | updated | 0.29.0 | 0.30.0 |
| @okfit/core | dependency | updated | 0.14.0 | 0.15.0 |
| @okfit/engine | dependency | updated | 0.21.2 | 0.22.0 |
| @okfit/profiles | dependency | updated | 0.15.2 | 0.16.0 |

## 0.17.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | dependency | updated | 0.33.0 | 0.34.0 |
| @okfit/engine | dependency | updated | 0.21.1 | 0.21.2 |
| @okfit/profiles | dependency | updated | 0.15.1 | 0.15.2 |

## 0.17.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.4 | 4.1.5 |
| @effected/cli-kit | dependency | updated | 0.30.0 | 0.30.1 |
| @effected/git | dependency | updated | 0.32.0 | 0.33.0 |
| @okfit/engine | dependency | updated | 0.21.0 | 0.21.1 |
| @okfit/profiles | dependency | updated | 0.15.0 | 0.15.1 |
| effect | dependency | updated | 4.1.4 | 4.1.5 |

## 0.17.0

### Features

- `okfit context --format json` now carries `cli_version`, the running `@okfit/cli` version, so the agent plugin can tell when a project resolves a CLI older than the plugin expects.
- Add `okfit query browse`, an interactive read-only browser over the bundle, and open it from bare `okfit query` on a terminal. Concepts are grouped by type and filterable by type and tag, with a Detail tab (trust fields, verified entries, scrollable body) and a Neighbours tab where Enter follows a link. Esc or `q` exits 0; a run that is not interactive exits 64 with a hint to use `okfit query list`, `get` or `neighbors`.
- `okfit validate` and `okfit lint` now report references to gitignored or untracked files as `resource-ignored` and `resource-untracked`. `--skip-provenance` also skips these git-backed lints, so the PostToolUse hook stays git-free.

### Bug Fixes

- Fix GitHub annotation file paths on Windows runners: a bundle outside the workspace no longer yields a `..\` path, and workspace-relative paths always use forward slashes.
- Interactive `okfit sync` now shows its plan as part of the confirm screen instead of printing it first, so a prompt that cannot mount no longer prints the plan twice.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.13.5 | 0.14.0 |
| @okfit/engine | dependency | updated | 0.20.7 | 0.21.0 |
| @okfit/profiles | dependency | updated | 0.14.7 | 0.15.0 |

## 0.16.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.29.1 | 0.30.0 |
| @effected/config-file | dependency | updated | 0.28.0 | 0.29.0 |
| @effected/glob | dependency | updated | 0.22.0 | 0.23.0 |
| @effected/walker | dependency | updated | 0.29.0 | 0.30.0 |
| @okfit/core | dependency | updated | 0.13.4 | 0.13.5 |
| @okfit/engine | dependency | updated | 0.20.6 | 0.20.7 |
| @okfit/profiles | dependency | updated | 0.14.6 | 0.14.7 |

## 0.16.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.29.0 | 0.29.1 |
| @effected/schemastore | dependency | updated | 0.33.0 | 0.33.1 |
| @okfit/engine | dependency | updated | 0.20.5 | 0.20.6 |

## 0.16.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | 0.28.2 | 0.29.0 |
| @effected/config-file | dependency | updated | 0.27.1 | 0.28.0 |
| @effected/glob | dependency | updated | 0.21.0 | 0.22.0 |
| @effected/schemastore | dependency | updated | 0.32.0 | 0.33.0 |
| @effected/walker | dependency | updated | 0.28.0 | 0.29.0 |
| @okfit/core | dependency | updated | 0.13.3 | 0.13.4 |
| @okfit/engine | dependency | updated | 0.20.4 | 0.20.5 |
| @okfit/profiles | dependency | updated | 0.14.5 | 0.14.6 |

## 0.16.4

### Build System

- Pins every `effect`, `@effect/*` and `@effected/*` runtime dependency to an exact version instead of a caret. An installed okfit now runs exactly the kit it was tested with: a newer kit patch reaches it only through a new okfit release, and okfit no longer conflicts with a host repository that has moved to a newer Effect or kit release.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.1.3 | 4.1.4 |
| @effected/cli-kit | dependency | updated | ^0.28.1 | 0.28.2 |
| @effected/config-file | dependency | updated | ^0.27.1 | 0.27.1 |
| @effected/env | dependency | updated | ^0.12.0 | 0.12.0 |
| @effected/git | dependency | updated | ^0.32.0 | 0.32.0 |
| @effected/glob | dependency | updated | ^0.21.0 | 0.21.0 |
| @effected/jsonc | dependency | updated | ^0.25.0 | 0.25.0 |
| @effected/kit | dependency | updated | ^0.14.0 | 0.14.0 |
| @effected/markdown | dependency | updated | ^0.29.0 | 0.29.0 |
| @effected/schemastore | dependency | updated | ^0.32.0 | 0.32.0 |
| @effected/source | dependency | updated | ^0.5.0 | 0.5.0 |
| @effected/toml | dependency | updated | ^0.20.0 | 0.20.0 |
| @effected/walker | dependency | updated | ^0.28.0 | 0.28.0 |
| @effected/yaml | dependency | updated | ^0.30.0 | 0.30.0 |
| @okfit/engine | dependency | updated | 0.20.3 | 0.20.4 |
| effect | dependency | updated | 4.1.3 | 4.1.4 |

## 0.16.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | ^0.28.0 | ^0.28.1 |
| @effected/config-file | dependency | updated | ^0.27.0 | ^0.27.1 |
| @effected/walker | dependency | updated | ^0.27.0 | ^0.28.0 |
| @okfit/core | dependency | updated | 0.13.2 | 0.13.3 |
| @okfit/engine | dependency | updated | 0.20.2 | 0.20.3 |
| @okfit/profiles | dependency | updated | 0.14.4 | 0.14.5 |

## 0.16.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ~4.1.2 | 4.1.3 |
| @effected/cli-kit | dependency | updated | ^0.27.1 | ^0.28.0 |
| @effected/config-file | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/env | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/git | dependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/glob | dependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/jsonc | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/kit | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/markdown | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/schemastore | dependency | updated | ^0.31.0 | ^0.32.0 |
| @effected/source | dependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/toml | dependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/walker | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/yaml | dependency | updated | ^0.29.0 | ^0.30.0 |
| @okfit/core | dependency | updated | 0.13.1 | 0.13.2 |
| @okfit/engine | dependency | updated | 0.20.1 | 0.20.2 |
| @okfit/profiles | dependency | updated | 0.14.3 | 0.14.4 |
| effect | dependency | updated | ~4.1.2 | 4.1.3 |

[#370][#370]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#370]: https://github.com/spencerbeggs/okfit/pull/370

## 0.16.1

### Build System

- Builds with `effected package build` instead of `@savvy-web/bundler`. The published artifact's shape and paths are unchanged.
- Each bin entry registers tsx itself when it runs as TypeScript source; the published JavaScript is unaffected. [#367][#367]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | ^0.27.0 | ^0.27.1 |
| @effected/config-file | dependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/glob | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/schemastore | dependency | updated | ^0.30.0 | ^0.31.0 |
| @effected/walker | dependency | updated | ^0.25.1 | ^0.26.0 |
| @okfit/core | dependency | updated | 0.13.0 | 0.13.1 |
| @okfit/engine | dependency | updated | 0.20.0 | 0.20.1 |
| @okfit/profiles | dependency | updated | 0.14.2 | 0.14.3 |

[#367][#367]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#367]: https://github.com/spencerbeggs/okfit/pull/367

## 0.16.0

### Breaking Changes

- `okfit sync`, `okfit verify` and `okfit mv` now refuse a concept file without write permission and leave it untouched. They used to replace a read-only file anyway, because the write went through a temp file and a rename.

- To keep writing to such a file, restore its write permission with `chmod u+w <file>` first.

- The `broken-links` lint now resolves a `#fragment` against `github-slugger` slugs. Each space in a heading becomes one hyphen with no trimming or collapsing, underscores and combining marks are kept, and repeated headings always get unique slugs.

#### Migrating

- A link written to the old form now reports `broken-links`. The diagnostic names the new anchor, so each one can be fixed from its own message:

```text
Link target "b.md#a-b" exists but has no heading "#a-b"; did you mean "#a--b"?
```

- Run `okfit validate` after upgrading to find them. Headings with an em dash, an ampersand or an underscore are the likely ones: `## A — B` is now `#a--b`, and `## foo_bar` is now `#foo_bar`.

- Parity is with `github-slugger`, not with GitHub itself, whose algorithm is not public. [#362][#362]

### Bug Fixes

- `okfit verify` no longer leaves a stray temp file behind when writing a concept fails partway, and two concurrent runs no longer share one temp file name [#362][#362]
- Usage-error help no longer writes ANSI colour into a redirected stderr while stdout is on a terminal [#362][#362]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli-kit | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/config-file | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/env | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/glob | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/jsonc | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/kit | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/markdown | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/schemastore | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/source | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/toml | dependency | updated | ^0.19.0 | ^0.19.1 |
| @effected/walker | dependency | updated | ^0.25.0 | ^0.25.1 |
| @effected/yaml | dependency | updated | ^0.28.0 | ^0.29.0 |
| @okfit/core | dependency | updated | 0.12.1 | 0.13.0 |
| @okfit/engine | dependency | updated | 0.19.1 | 0.20.0 |
| @okfit/profiles | dependency | updated | 0.14.1 | 0.14.2 |

[#362][#362]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#362]: https://github.com/spencerbeggs/okfit/pull/362

## 0.15.3

### Refactoring

- Imports the kit's front-end libraries under their new names, `@effected/cli-kit` (was `@effected/cli`) and `@effected/kit` (was `@effected/engine`). The CLI's behaviour and exports are unchanged; types the declarations re-export, such as `CliTheme` and `FailureDetails`, now resolve from `@effected/cli-kit`. [#357][#357]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | removed | ^0.25.0 | — |
| @effected/engine | dependency | removed | ^0.11.0 | — |
| @effect/platform-node | dependency | updated | ~4.1.1 | ~4.1.2 |
| @effected/config-file | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/env | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/git | dependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/glob | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/jsonc | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/markdown | dependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/schemastore | dependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/source | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/toml | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/walker | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/yaml | dependency | updated | ^0.27.0 | ^0.28.0 |
| @okfit/core | dependency | updated | 0.12.0 | 0.12.1 |
| @okfit/engine | dependency | updated | 0.19.0 | 0.19.1 |
| @okfit/profiles | dependency | updated | 0.14.0 | 0.14.1 |
| effect | dependency | updated | ~4.1.1 | ~4.1.2 |
| @effected/cli-kit | dependency | added | — | ^0.26.0 |
| @effected/kit | dependency | added | — | ^0.12.0 |

[#357][#357]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#357]: https://github.com/spencerbeggs/okfit/pull/357

## 0.15.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.7 | ~4.1.1 |
| @effected/cli | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/config-file | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/engine | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/env | dependency | updated | ^0.7.0 | ^0.9.0 |
| @effected/git | dependency | updated | ^0.27.0 | ^0.29.0 |
| @effected/glob | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/jsonc | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/markdown | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/schemastore | dependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/source | dependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/toml | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/walker | dependency | updated | ^0.22.0 | ^0.24.0 |
| @effected/yaml | dependency | updated | ^0.26.0 | ^0.27.0 |
| @okfit/core | dependency | updated | 0.11.8 | 0.12.0 |
| @okfit/engine | dependency | updated | 0.18.2 | 0.19.0 |
| @okfit/profiles | dependency | updated | 0.13.0 | 0.14.0 |
| effect | dependency | updated | ^4.0.7 | ~4.1.1 |

[#354][#354]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#354]: https://github.com/spencerbeggs/okfit/pull/354

## 0.15.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.6 | ^4.0.7 |
| @effected/cli | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/config-file | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/engine | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/env | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/git | dependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/glob | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/jsonc | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/markdown | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/schemastore | dependency | updated | ^0.26.3 | ^0.27.0 |
| @effected/toml | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/walker | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/yaml | dependency | updated | ^0.25.1 | ^0.26.0 |
| @okfit/core | dependency | updated | 0.11.7 | 0.11.8 |
| @okfit/engine | dependency | updated | 0.18.1 | 0.18.2 |
| @okfit/profiles | dependency | updated | 0.12.0 | 0.13.0 |
| effect | dependency | updated | ^4.0.6 | ^4.0.7 |
| @effected/source | dependency | added | — | ^0.1.0 |

[#339][#339]

### Maintenance

- The `--format` flag is declared with `CliFormat.flag` on every command, and JSON prints through `CliFormat.printJson`. Accepted values and defaults are unchanged, and the JSON is the same single line; under GitHub Actions a `##[` inside it is written as a JSON escape, which parses to the same value. Help and usage-error text now list the choices as `json, human` (`graph`: `json, mermaid, dot`). [#339][#339]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#339]: https://github.com/spencerbeggs/okfit/pull/339

## 0.15.0

### Breaking Changes

- `okfit --version` now prints the carrier package at the end of the line when the bin was installed through one, instead of after the CLI version:

```text
okfit 0.15.0 (engine 0.19.0, okf 0.2, config-schema 1.0) via @okfit/plugin 0.6.0
```

- A direct install is unchanged (`okfit 0.15.0 (engine 0.19.0, okf 0.2, config-schema 1.0)`). The suffix is now appended by `@effected/cli`'s `CliRuntime.main` `distribution` option, the same carrier the `--format json` envelopes report as `distribution`. A script that parsed the line by position should match `via <name> <version>` at the end, or read `distribution` from any `--format json` report instead. [#334][#334]

### Bug Fixes

- The interactive `okfit verify` picker now offers every drifted concept, whatever its type, alongside the unattested concepts of `require_verified` types. Before, a drifted Interface, Module or other non-required type got a `verified-drift` warning telling you to re-run `okfit verify`, but the picker never listed it. A concept of such a type that nobody has verified is still left out.
- `okfit verify --all` takes the same drifted concepts of any type. With `--type`, it still takes exactly the named types. [#334][#334]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.22.2 | ^0.23.0 |
| @effected/config-file | dependency | updated | ^0.20.1 | ^0.21.0 |
| @effected/engine | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/env | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/git | dependency | updated | ^0.25.1 | ^0.26.0 |
| @effected/glob | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/jsonc | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/schemastore | dependency | updated | ^0.26.2 | ^0.26.3 |
| @effected/walker | dependency | updated | ^0.20.1 | ^0.21.0 |
| @okfit/core | dependency | updated | 0.11.6 | 0.11.7 |
| @okfit/engine | dependency | updated | 0.18.0 | 0.18.1 |
| @okfit/profiles | dependency | updated | 0.11.0 | 0.12.0 |

[#334][#334]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#334]: https://github.com/spencerbeggs/okfit/pull/334

## 0.14.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.22.1 | ^0.22.2 |
| @effected/config-file | dependency | updated | ^0.20.0 | ^0.20.1 |
| @effected/git | dependency | updated | ^0.25.0 | ^0.25.1 |
| @effected/walker | dependency | updated | ^0.20.0 | ^0.20.1 |
| @okfit/engine | dependency | updated | 0.17.0 | 0.18.0 |

[#322][#322]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#322]: https://github.com/spencerbeggs/okfit/pull/322

## 0.14.0

### Features

- `okfit sync --staged` runs all three modes by default, so a pre-commit hook commits each concept's `log.md` entry alongside it instead of leaving it for a follow-up commit
- `okfit sync --staged --only log` is now a valid narrowing rather than a usage error (exit 64)

### Bug Fixes

- `okfit sync --staged` in a linked git worktree stages regenerated sub-directory indexes at their real paths instead of a phantom repo-root `decisions/index.md` [#320][#320]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.22.0 | ^0.22.1 |
| @effected/config-file | dependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/schemastore | dependency | updated | ^0.26.1 | ^0.26.2 |
| @effected/walker | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/yaml | dependency | updated | ^0.25.0 | ^0.25.1 |
| @okfit/core | dependency | updated | 0.11.5 | 0.11.6 |
| @okfit/engine | dependency | updated | 0.16.5 | 0.17.0 |
| @okfit/profiles | dependency | updated | 0.10.6 | 0.11.0 |

[#320][#320]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#320]: https://github.com/spencerbeggs/okfit/pull/320

## 0.13.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.20.0 | ^0.22.0 |
| @effected/config-file | dependency | updated | ^0.18.0 | ^0.19.1 |
| @effected/git | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/jsonc | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | dependency | updated | ^0.20.0 | ^0.22.0 |
| @effected/schemastore | dependency | updated | ^0.25.0 | ^0.26.1 |
| @effected/toml | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/yaml | dependency | updated | ^0.23.0 | ^0.25.0 |
| @okfit/core | dependency | updated | 0.11.4 | 0.11.5 |
| @okfit/engine | dependency | updated | 0.16.4 | 0.16.5 |
| @okfit/profiles | dependency | updated | 0.10.5 | 0.10.6 |

[#316][#316]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#316]: https://github.com/spencerbeggs/okfit/pull/316

## 0.13.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.5 | ^4.0.6 |
| @effected/cli | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/config-file | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/engine | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/env | dependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/git | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/glob | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/jsonc | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/markdown | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/schemastore | dependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/toml | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/walker | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/yaml | dependency | updated | ^0.22.0 | ^0.23.0 |
| @okfit/core | dependency | updated | 0.11.3 | 0.11.4 |
| @okfit/engine | dependency | updated | 0.16.3 | 0.16.4 |
| @okfit/profiles | dependency | updated | 0.10.4 | 0.10.5 |
| effect | dependency | updated | ^4.0.5 | ^4.0.6 |

[#310][#310]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#310]: https://github.com/spencerbeggs/okfit/pull/310

## 0.13.3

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

## 0.13.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.4 | ^4.0.5 |
| @effected/cli | dependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/config-file | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/engine | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/env | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/git | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/glob | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/jsonc | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/markdown | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/schemastore | dependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/toml | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/walker | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/yaml | dependency | updated | ^0.21.0 | ^0.22.0 |
| @okfit/core | dependency | updated | 0.11.1 | 0.11.2 |
| @okfit/engine | dependency | updated | 0.16.1 | 0.16.2 |
| @okfit/profiles | dependency | updated | 0.10.2 | 0.10.3 |
| effect | dependency | updated | ^4.0.4 | ^4.0.5 |
| react | dependency | updated | ^19.3.0 | ^19.3.1 |

[#300][#300]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#300]: https://github.com/spencerbeggs/okfit/pull/300

## 0.13.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.3 | ^4.0.4 |
| @effected/cli | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/config-file | dependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/engine | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/env | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/git | dependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/glob | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/jsonc | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/markdown | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/schemastore | dependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/toml | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/walker | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/yaml | dependency | updated | ^0.20.0 | ^0.21.0 |
| @okfit/core | dependency | updated | 0.11.0 | 0.11.1 |
| @okfit/engine | dependency | updated | 0.16.0 | 0.16.1 |
| @okfit/profiles | dependency | updated | 0.10.1 | 0.10.2 |
| effect | dependency | updated | ^4.0.3 | ^4.0.4 |

[#292][#292]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#292]: https://github.com/spencerbeggs/okfit/pull/292

## 0.13.0

### Breaking Changes

#### The project root is a flag

- Every command takes the project root as `--root <dir>` instead of a trailing `[path]` positional, so positionals name concept targets everywhere. Replace `okfit validate ./project` with `okfit validate --root ./project`.
- Update the okfit agent plugin (`@okfit/ai-plugins`) together with the CLI: a plugin from before this release passes the project root as a positional, which this CLI now reads as a concept target and refuses.

#### An unknown concept is a usage error

- An unknown concept id is now a usage error (exit 64) on `okfit verify`, listing every bad target with a suggestion, instead of exit 3.
- An unknown concept on `okfit query get` is exit 64, not 3.

### Features

#### Several concepts at once

- `okfit verify` and `okfit verify --revoke` take any number of concept targets, mixing ids and paths. Nothing is written unless every target resolves.
- `okfit query get` takes several targets and returns a JSON array for more than one; `okfit validate` and `okfit lint` take optional targets that scope the reported diagnostics.

#### okfit mv

- `okfit mv <from> <to>` moves a concept and rewrites every reference to it across the bundle. `--dry-run` prints the plan, including every file that will need re-verifying.
- `okfit mv` refuses to move the bundle's root `project.md` and a destination that reaches outside the bundle through a symlink (exit `64`, nothing written).

### Bug Fixes

- `okfit sync` creates the `index.md` of a directory that holds only a nested directory, and `okfit validate` warns (`missing-index`) when one is missing. [#284][#284]

### Tests

- Preload the diff-preview module before picker tests begin waiting for the screen to mount. [#284][#284]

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

## 0.12.0

### Breaking Changes

- The JSON output of three commands changed:

- `okfit sync --format json` mode results gain a `migrated` id list.

- `okfit sync --publication --format json` renames `digests[].body_sha256` to `digests[].body`, a 16-hex digest. Scripts reading the old key must read `body`.

- `okfit verify --format json` gains an optional `prior_integrity` field when the concept's prior human verification had drifted.

- Digests are 16 hex characters, and `okfit sync` migrates legacy `body_sha256` fields to the `integrity` family.

- `okfit query list --verified` now means verified and still current: concepts whose content drifted since verification no longer match. Use the new `--unverified` for concepts never verified.

- Migration: scripts that relied on `--verified` matching every concept ever verified should also run `okfit query list --drifted` to include drifted ones.

### Features

#### Verification binds content

- `okfit verify` records `integrity.verified { by, at, content }`, a digest of the body plus authored frontmatter. Editing a verified concept afterwards raises the `verified-drift` lint (default `warn`); batch verify and the picker offer drifted concepts again.

#### Revoke

- `okfit verify --revoke <id>` removes your verification from a concept. With `--format json` it prints a new envelope: `id`, `path`, `revoked_by`, `removed` (the timestamps removed), `binding_cleared` and `dry_run`.

#### Review drift before re-verifying

#### Trust signal in query

- `okfit query list --drifted` lists concepts edited after they were verified, and `--stale` lists concepts past their `stale_after`
- `okfit query list` shows a trust column
- `okfit query get` prints tier, integrity and stale lines
- `okfit query get --format json` includes a `drift` object for drifted concepts

#### Trust summary in context

- `okfit context --trust` appends a trust summary of the bundle.

#### Drift preview in the verify picker

- The interactive `okfit verify` picker previews the diff of a drifted concept before you confirm re-verification. [#280][#280]
- On an interactive terminal, `okfit verify <id>` on a drifted concept shows the git diff since its last verification and asks you to confirm. Pass `--no-diff` to skip the diff and the prompt. When you had verified the concept before, the output opens with `re-verifying (was drifted: <reason>)`. [#278][#278]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.2 | 4.0.2 |
| @effect/platform-node-shared | dependency | updated | 4.0.2 | ^4.0.3 |
| @effected/cli | dependency | updated | ^0.16.2 | ^0.16.2 |
| @effected/config-file | dependency | updated | ^0.14.3 | ^0.14.3 |
| @effected/engine | dependency | updated | ^0.4.1 | ^0.4.1 |
| @effected/env | dependency | updated | ^0.1.2 | ^0.1.2 |
| @effected/git | dependency | updated | ^0.20.1 | ^0.20.1 |
| @effected/glob | dependency | updated | ^0.10.1 | ^0.10.1 |
| @effected/jsonc | dependency | updated | ^0.15.2 | ^0.15.2 |
| @effected/markdown | dependency | updated | ^0.15.2 | ^0.15.2 |
| @effected/schemastore | dependency | updated | ^0.21.5 | ^0.21.5 |
| @effected/toml | dependency | updated | ^0.11.2 | ^0.11.2 |
| @effected/walker | dependency | updated | ^0.15.1 | ^0.15.1 |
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

[#282]: https://github.com/spencerbeggs/okfit/pull/282

## 0.11.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.15.0 | ^0.16.1 |
| @effected/env | dependency | updated | ^0.1.0 | ^0.1.1 |
| @effected/schemastore | dependency | updated | ^0.21.3 | ^0.21.4 |
| @okfit/engine | dependency | updated | 0.14.0 | 0.14.1 |

[#273][#273]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#273]: https://github.com/spencerbeggs/okfit/pull/273

## 0.11.0

### Features

- `okfit stale --verify` re-attests stale concepts and rolls their `stale_after` forward; add `--dry-run` to preview.
- Interactive `okfit sync` now shows the plan and asks for confirmation before writing. Pass `--yes` to skip the prompt.
- Human-readable reports render through the `@effected/cli` Doc IR, with OSC 8 links to files. `validate` and `lint` also emit GitHub Actions annotations, with paths relative to `GITHUB_WORKSPACE`.
- Adds new render exports for the human reports.
- An interactive `okfit sync` refuses to write if a planned file changed while the confirm was open. It exits `3` and writes nothing; re-run sync. [#267][#267]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.9.1 | 0.9.2 |
| @okfit/engine | dependency | updated | 0.13.2 | 0.14.0 |
| @okfit/profiles | dependency | updated | 0.9.0 | 0.9.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#267]: https://github.com/spencerbeggs/okfit/pull/267

## 0.10.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/schemastore | dependency | updated | ^0.21.2 | ^0.21.3 |
| @okfit/engine | dependency | updated | 0.13.1 | 0.13.2 |

[#263][#263]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#263]: https://github.com/spencerbeggs/okfit/pull/263

## 0.10.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.1 | ^4.0.2 |
| @effected/cli | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/schemastore | dependency | updated | ^0.21.1 | ^0.21.2 |
| @okfit/engine | dependency | updated | 0.13.0 | 0.13.1 |
| effect | dependency | updated | ^4.0.1 | ^4.0.2 |
| ink | dependency | updated | ^7.1.1 | ^8.0.0 |
| react | dependency | updated | ^19.2.0 | ^19.3.0 |

[#261][#261]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#261]: https://github.com/spencerbeggs/okfit/pull/261

## 0.10.0

### Breaking Changes

- `renderFailure` now takes the kit's `FailureDetails` as a required second argument, `renderFailure(error, details)`. [#251][#251]

### Features

- Send a usage error's help to stderr beside the parse errors, so stdout stays empty for the plugin hooks that parse it as JSON. An explicit `--help` and a bare command group still print help on stdout.
- Skip the `okfit init` profile screen when only one profile is registered; the wizard uses it without asking.

### Bug Fixes

- Stop colouring a redirected stderr: `okfit ... 2>err.log` no longer writes colour escapes into the file when stdout is a terminal.
- Render a defect (a bug, not a failure the caller caused) as the error plus a `Please report at` issue link, and a typed failure as one line.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | ^4.0.0 | ^4.0.1 |
| @effected/cli | dependency | updated | ^0.11.0 | ^0.13.0 |
| @effected/config-file | dependency | updated | ^0.14.0 | ^0.14.2 |
| @effected/engine | dependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/jsonc | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/markdown | dependency | updated | ^0.15.0 | ^0.15.1 |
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

## 0.9.0

### Features

- Add `okfit sync --publication <id>` to restamp the `renders` digests of a single Publication after you re-render its page. Combining it with `--only`, `--staged`, or `--since` exits 64. [#237][#237]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.8.5 | 0.9.0 |
| @okfit/engine | dependency | updated | 0.11.1 | 0.12.0 |
| @okfit/profiles | dependency | updated | 0.8.3 | 0.9.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#237]: https://github.com/spencerbeggs/okfit/pull/237

## 0.8.1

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

## 0.8.0

### Breaking Changes

- The exported `line` and `human` renderers take `{ paint: SeverityPaint }` instead of `{ color: boolean }`. `SeverityPaint` is a new exported type; callers that passed `color` must supply a paint function per severity instead

### Features

#### Interactive verify picker

- A bare `okfit verify` in a terminal opens an interactive picker: choose concepts by type, review a confirm step with a promote-drafts toggle, and the selection is written in one all-or-nothing pass
- Esc, `q`, Ctrl-C or answering no exits 130 with nothing written
- Without a terminal, a bare `okfit verify` exits 64 with the hint "(run in a terminal to pick interactively)"

#### Interactive init

- `okfit init` prompts for the profile, the bundle directory and the config location when run in a terminal
- New flags `--bundle <dir>` and `--config-location <.config/okfit.toml|okfit.toml|.okfit.toml>` answer those prompts up front; `InitBundleDirError` is exported for an invalid bundle directory

#### Audience flags

- New global flags `--audience <human|agent|ci>`, `--human`, `--agent` and `--ci` choose who the output is for, and `OKFIT_AUDIENCE` sets it from the environment
- Passing more than one of them exits 64; an audience never refuses a command

#### Colour

- Colour now follows Node's precedence: `FORCE_COLOR` beats `NO_COLOR`
- The interactive screens use `ink` and `react`, loaded only when a screen mounts, so non-interactive commands do not pay for them [#225][#225]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.118 | ^4.0.0 |
| @effected/cli | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/config-file | dependency | updated | ^0.13.1 | ^0.14.0 |
| @effected/engine | dependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/git | dependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/glob | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/jsonc | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/markdown | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/schemastore | dependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/toml | dependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/walker | dependency | updated | ^0.14.1 | ^0.15.0 |
| @effected/yaml | dependency | updated | ^0.18.0 | ^0.19.0 |
| @okfit/core | dependency | updated | 0.8.3 | 0.8.4 |
| @okfit/engine | dependency | updated | 0.10.0 | 0.11.0 |
| @okfit/profiles | dependency | updated | 0.8.2 | 0.8.3 |
| effect | dependency | updated | 4.0.0-rc.118 | ^4.0.0 |
| @effected/env | dependency | added | — | ^0.1.0 |
| ink | dependency | added | — | ^7.1.1 |
| react | dependency | added | — | ^19.2.0 |

[#225][#225]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#225]: https://github.com/spencerbeggs/okfit/pull/225

## 0.7.0

### Features

#### Settle a draft in one command

- `okfit verify <id> --stable` (or `--draft`, closing #185) sets the concept's `status` in the same write as the attestation. Passing both flags, or either with `--all` or `--type`, exits `64`. A concept already at the target status gets no status edit, and the output and JSON envelope report the change as `status: { from, to }`.

#### okfit query

- `okfit query list` filters concepts by `--type`, `--tag`, `--status` and `--verified`/`--unverified`
- `okfit query get <id>` prints one concept with its frontmatter and links
- `okfit query neighbors <id>` prints a concept's outgoing and incoming links
- Each takes `--format json` and exits `3` for an unknown id and `64` for an undeclared type or tag

### Bug Fixes

- `okfit verify --all` and `--type` skip `deprecated` concepts instead of re-attesting them, reporting the reason `deprecated`, closing #143
- `okfit verify` no longer drops a leading UTF-8 byte-order mark when it writes a concept back [#213][#213]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.9.4 | 0.10.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#213]: https://github.com/spencerbeggs/okfit/pull/213

## 0.6.12

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.9.3 | 0.9.4 |

## 0.6.11

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.13.0 | ^0.13.1 |
| @effected/git | dependency | updated | ^0.18.1 | ^0.19.0 |
| @effected/walker | dependency | updated | ^0.13.0 | ^0.14.0 |
| @okfit/core | dependency | updated | 0.8.2 | 0.8.3 |
| @okfit/engine | dependency | updated | 0.9.2 | 0.9.3 |
| @okfit/profiles | dependency | updated | 0.8.1 | 0.8.2 |

[#203][#203]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#203]: https://github.com/spencerbeggs/okfit/pull/203

## 0.6.10

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | dependency | updated | ^0.16.0 | ^0.17.0 |
| @okfit/core | dependency | updated | 0.8.1 | 0.8.2 |
| @okfit/engine | dependency | updated | 0.9.1 | 0.9.2 |
| @okfit/profiles | dependency | updated | 0.8.1 | 0.8.1 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.6.9

### Bug Fixes

- Moved to `effect` 4.0.0-rc.118 import paths (the `effect/unstable/*` entry points were removed), fixing a startup failure when a consumer forces `effect` rc.118, for example in pre-commit hooks
- Kept the `sync` date flag's pattern in generated JSON Schema on rc.118
- Declared the `@effected/*` peers that `@okfit/core` and `@okfit/profiles` require, so installs no longer satisfy them from whatever version sits at the consumer root [#196][#196]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/cli | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/config-file | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/engine | dependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/git | dependency | updated | ^0.17.0 | ^0.18.1 |
| @effected/glob | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/jsonc | dependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/markdown | dependency | updated | ^0.12.1 | ^0.14.0 |
| @effected/toml | dependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/walker | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/yaml | dependency | updated | ^0.17.0 | ^0.18.0 |
| @okfit/core | dependency | updated | 0.8.0 | 0.8.1 |
| @okfit/engine | dependency | updated | 0.9.0 | 0.9.1 |
| @okfit/profiles | dependency | updated | 0.8.0 | 0.8.1 |
| effect | dependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |
| @effected/schemastore | dependency | added | — | ^0.16.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#196]: https://github.com/spencerbeggs/okfit/pull/196

## 0.6.8

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.8.0 | ^0.9.0 |

[#192][#192]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#192]: https://github.com/spencerbeggs/okfit/pull/192

## 0.6.7

### Bug Fixes

- `NO_COLOR` now disables colour for any non-empty value, matching the [no-color.org](https://no-color.org) rule. Previously only `NO_COLOR=1` had an effect; `NO_COLOR=true`, `NO_COLOR=yes`, or any other non-empty value was ignored. [#186][#186]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/markdown | dependency | updated | ^0.12.0 | ^0.12.1 |
| @okfit/engine | dependency | updated | 0.8.0 | 0.9.0 |
| @effected/engine | dependency | added | — | ^0.1.0 |

[#186][#186]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#186]: https://github.com/spencerbeggs/okfit/pull/186

## 0.6.6

### Documentation

- `okfit validate`'s text output now reports the line and column of the offending value for lint diagnostics that used to point at the start of the frontmatter block (`unknown-type`, `field-value-unknown`, `actor-prefix-unknown`, `stale`, `require-verified-unmet`), and `generated-at-drift`, `source-resource-missing`, `project-multiple` and `project-not-at-root` now carry a position where they had none. The JSON output's `range` field moves the same way. Tools that parse positions out of the text output should expect the new anchors; the diagnostic codes and files are unchanged. [#179][#179]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.7.4 | 0.8.0 |
| @okfit/engine | dependency | updated | 0.7.5 | 0.8.0 |
| @okfit/profiles | dependency | updated | 0.7.5 | 0.8.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#179]: https://github.com/spencerbeggs/okfit/pull/179

## 0.6.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |
| @effected/cli | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/config-file | dependency | updated | ^0.11.1 | ^0.12.0 |
| @effected/git | dependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/glob | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/jsonc | dependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/markdown | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/toml | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/walker | dependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/yaml | dependency | updated | ^0.16.0 | ^0.17.0 |
| @okfit/core | dependency | updated | 0.7.3 | 0.7.4 |
| @okfit/engine | dependency | updated | 0.7.4 | 0.7.5 |
| @okfit/profiles | dependency | updated | 0.7.4 | 0.7.5 |
| effect | dependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |

[#173][#173]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#173]: https://github.com/spencerbeggs/okfit/pull/173

## 0.6.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | dependency | updated | ^0.11.0 | ^0.11.1 |
| @effected/walker | dependency | updated | ^0.10.0 | ^0.11.0 |
| @okfit/core | dependency | updated | 0.7.2 | 0.7.3 |
| @okfit/engine | dependency | updated | 0.7.3 | 0.7.4 |
| @okfit/profiles | dependency | updated | 0.7.4 | 0.7.4 |

[#169][#169]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#169]: https://github.com/spencerbeggs/okfit/pull/169

## 0.6.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |
| @effected/cli | dependency | updated | ^0.5.2 | ^0.6.0 |
| @effected/config-file | dependency | updated | ^0.10.1 | ^0.11.0 |
| @effected/git | dependency | updated | ^0.15.2 | ^0.16.0 |
| @effected/glob | dependency | updated | ^0.6.1 | ^0.7.0 |
| @effected/jsonc | dependency | updated | ^0.11.1 | ^0.12.0 |
| @effected/markdown | dependency | updated | ^0.10.1 | ^0.11.0 |
| @effected/toml | dependency | updated | ^0.7.1 | ^0.8.0 |
| @effected/walker | dependency | updated | ^0.9.1 | ^0.10.0 |
| @effected/yaml | dependency | updated | ^0.15.2 | ^0.16.0 |
| @okfit/core | dependency | updated | 0.7.1 | 0.7.2 |
| @okfit/engine | dependency | updated | 0.7.2 | 0.7.3 |
| @okfit/profiles | dependency | updated | 0.7.3 | 0.7.4 |
| effect | dependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |

[#162][#162]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#162]: https://github.com/spencerbeggs/okfit/pull/162

## 0.6.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.5.1 | ^0.5.2 |
| @effected/config-file | dependency | updated | ^0.10.0 | ^0.10.1 |
| @effected/git | dependency | updated | ^0.15.1 | ^0.15.2 |
| @effected/glob | dependency | updated | ^0.6.0 | ^0.6.1 |
| @effected/jsonc | dependency | updated | ^0.11.0 | ^0.11.1 |
| @effected/markdown | dependency | updated | ^0.10.0 | ^0.10.1 |
| @effected/toml | dependency | updated | ^0.7.0 | ^0.7.1 |
| @effected/walker | dependency | updated | ^0.9.0 | ^0.9.1 |
| @effected/yaml | dependency | updated | ^0.15.1 | ^0.15.2 |
| @okfit/engine | dependency | updated | 0.7.1 | 0.7.2 |

[#156][#156]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#156]: https://github.com/spencerbeggs/okfit/pull/156

## 0.6.1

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

## 0.6.0

### Features

#### `sync --since` and `sync --staged`

```bash
okfit sync --since 2026-09-01   # log mode's inclusive floor
okfit sync --staged             # pre-commit mode
```

- `--since <YYYY-MM-DD>` sets log mode's inclusive floor, overriding the default of the newest date already in `log.md`.

- `--staged` stamps only the concepts currently in the git index — meant for a pre-commit hook — using `now` as `generated.at` and re-adding what's written. It defaults `--only` to `generated` and `index`; combining it with `--only log` fails at exit `64`.

#### `verify --all` and `verify --type`

- The concept id is now optional. Pass `--all` to attest every unverified concept whose type declares `require_verified`, or `--type <Type>` (repeatable) to narrow (or, without `--all`, define) the batch:

```bash
okfit verify --all
okfit verify --type Decision --type Convention
```

- Giving both an id and `--all`/`--type`, or neither, fails with a usage error at exit `64`. Passing an id positional together with `--all`/`--type` and no separate path is no longer ambiguous: the token is read as the project root, since an id is meaningless in batch mode.

- The human `sync` reason for `generated-missing` now names the fix directly — "has no generated block and actors.agent is not configured; set generated.by by hand or configure actors.agent" — instead of just describing the gap. With `actors.agent` configured, `okfit validate` now warns `generated-missing` for a concept sync would otherwise have to skip, rather than staying silent about it. [#141][#141]

#### Distribution-aware `main()`

- `main()` now accepts an options object of the new exported `MainOptions` type:

```ts
import { main } from "@okfit/cli/main";

main({ distribution: { name: "@okfit/plugin", version: "0.3.7" } });
```

- Passing a `distribution` threads it into every `--format json` envelope. Omit it (or call `main()` with no arguments) for a direct install of `@okfit/cli`, which reports `distribution: null`.

#### `okfit --version` output

- Widened to report every version that determines what a report says and what a config may contain:

```text
okfit 0.5.4 (engine 0.6.0, okf 0.2, config-schema 1.0)
okfit 0.5.4 via @okfit/plugin 0.3.7 (engine 0.6.0, okf 0.2, config-schema 1.0)
```

- replacing the previous `okfit v<version>` form. [#139][#139]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.6.0 | 0.7.0 |
| @okfit/engine | dependency | updated | 0.6.0 | 0.7.0 |
| @okfit/profiles | dependency | updated | 0.7.1 | 0.7.2 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#139]: https://github.com/spencerbeggs/okfit/pull/139

[#141]: https://github.com/spencerbeggs/okfit/pull/141

## 0.5.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.5.0 | 0.6.0 |
| @okfit/engine | dependency | updated | 0.5.0 | 0.6.0 |
| @okfit/profiles | dependency | updated | 0.7.0 | 0.7.1 |

## 0.5.3

### Bug Fixes

- `validate` now surfaces two additional lint diagnostics from `@okfit/core`/`@okfit/engine`: `status-missing` (off by default) and `source-resource-missing` (warn by default), plus more accurate `broken-links` reporting for links whose target file exists but is missing the linked heading.
- `sync`'s generated `index.md` entries now escape markdown-active characters in concept titles and descriptions, so text containing them (``\ < > * _ ` [ ]``) renders as literal characters instead of broken formatting. [#120][#120]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.4.1 | ^0.5.1 |
| @effected/config-file | dependency | updated | ^0.9.0 | ^0.10.0 |
| @okfit/core | dependency | updated | 0.4.1 | 0.5.0 |
| @okfit/engine | dependency | updated | 0.4.1 | 0.5.0 |
| @okfit/profiles | dependency | updated | 0.6.0 | 0.7.0 |

[#121][#121]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#120]: https://github.com/spencerbeggs/okfit/pull/120

[#121]: https://github.com/spencerbeggs/okfit/pull/121

## 0.5.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/engine | dependency | updated | 0.4.0 | 0.4.1 |
| @okfit/profiles | dependency | updated | 0.5.0 | 0.6.0 |

## 0.5.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @okfit/core | dependency | updated | 0.4.0 | 0.4.1 |
| @okfit/engine | dependency | updated | 0.3.0 | 0.4.0 |
| @okfit/profiles | dependency | updated | 0.4.0 | 0.5.0 |

## 0.5.0

### Features

- `okfit context`'s `human` output now renders each type's constraints under its bullet: required keys, whether `verified` is required, and its declared fields with their enum values or `path` kind — so the same information a lint error would otherwise be the first place to reveal is visible up front. [#64][#64]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/cli | dependency | updated | ^0.4.0 | ^0.4.1 |
| @effected/config-file | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/git | dependency | updated | ^0.15.0 | ^0.15.1 |
| @effected/walker | dependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/yaml | dependency | updated | ^0.15.0 | ^0.15.1 |
| @okfit/core | dependency | updated | 0.3.1 | 0.4.0 |
| @okfit/engine | dependency | updated | 0.2.1 | 0.3.0 |
| @okfit/profiles | dependency | updated | 0.3.1 | 0.4.0 |

[#64][#64]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#64]: https://github.com/spencerbeggs/okfit/pull/64

## 0.4.1

### Refactoring

- Ports every command to the rc.113 PascalCase CLI constructors (`Flag.String`, `Flag.Boolean`, `Flag.File`, `Flag.Literals`, `Argument.Path`, and friends); parsing, help output and exit codes are unchanged. [#55][#55]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effect/platform-node | dependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |
| @effected/cli | dependency | updated | ^0.3.1 | ^0.4.0 |
| @effected/config-file | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/git | dependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/glob | dependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/jsonc | dependency | updated | ^0.9.0 | ^0.11.0 |
| @effected/markdown | dependency | updated | ^0.9.1 | ^0.10.0 |
| @effected/toml | dependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/walker | dependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/yaml | dependency | updated | ^0.14.0 | ^0.15.0 |
| @okfit/core | dependency | updated | 0.3.0 | 0.3.1 |
| @okfit/engine | dependency | updated | 0.2.0 | 0.2.1 |
| @okfit/profiles | dependency | updated | 0.3.0 | 0.3.1 |
| effect | dependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |

[#55][#55]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#55]: https://github.com/spencerbeggs/okfit/pull/55

## 0.4.0

### Breaking Changes

- `okfit validate --skip-provenance` no longer silences the
  `generated-at-drift` lint entirely (issue #19). It now skips only the
  git-derived fallback check — the one used for a concept with no
  recorded `generated.body_sha256`. A bundle that has run `okfit sync`
  since this field was introduced still gets checked with the flag set:
  the comparison is over text already in memory, so it spawns no git
  process and still reports a body edited without a re-stamp. Anyone
  scripting around `--skip-provenance` to fully suppress
  `generated-at-drift` for a migrated bundle will start seeing that
  diagnostic again. [#49][#49]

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

### Breaking Changes

#### Public API surface narrowed to the CLI's own surface

- `@okfit/cli`'s barrel (`@okfit/cli`) no longer re-exports `@okfit/engine`'s public surface. `@okfit/cli` is now a presentation shell: commands, human renderers, `renderFailure`, and the bin/main wiring. The platform layer, config discovery, and the validate/verify/sync/init/context programs moved to `@okfit/engine` in a prior release; this release removes the compatibility re-export, so those symbols moved rather than disappeared.

- The following are no longer exported from `@okfit/cli` — import them from `@okfit/engine` instead:

- Types: `ContextResult`, `ContextRunOptions`, `DiagnosticSource`, `DiscoveredConfig`, `RenderedDiagnostic`, `ResolveProjectConfigInput`, `ResolvedProjectConfig`, `RunOptions`, `RunResult`, `ScaffoldFile`, `ScaffoldOptions`, `Tally`

- Values: `CONFIG_RELATIVE_PATH`, `ConfigMalformedError`, `ConfigPathNotFoundError`, `ContextEnvelope`, `ContextTag`, `ContextType`, `DEFAULT_PROFILE_NAME`, `InitOverwriteError`, `JsonDiagnostic`, `JsonEnvelope`, `JsonErrorEnvelope`, `JsonSummary`, `VerifyConceptNotFoundError`, `VerifyEnvelope`, `VerifyUnsupportedFrontmatterError`, `buildConfigLayer`, `collect`, `configValue`, `contextEnvelope`, `files`, `forDiagnostics`, `json`, `jsonError`, `provideConfig`, `resolveBundleRoot`, `resolveProjectConfig`, `resolveProjectRoot`, `run`, `runContext`, `sort`, `tally`, `targetPaths`, `verifyEnvelope`

- The re-exported `ConfigReadError` type (originally from `@effected/config-file`) is also dropped; it was never part of `renderFailure`'s public contract.

- Everything else — `rootCommand`, `renderFailure`, `humanContext`, `human`, `line`, `summary`, the `Counts` type, `VerifyLines`, `humanVerify`, `CLI_VERSION` — is unchanged and stays defined in `@okfit/cli`.

- `@okfit/cli`'s `./main` export condition (`src/main.ts`, the assembled program) is also now supported public surface — it is what `@okfit/plugin`'s bin shims import. [#28][#28]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/app | dependency | removed | ^0.15.0 | — |
| @effected/store | dependency | removed | ^0.7.0 | — |
| @effected/xdg | dependency | removed | ^0.4.1 | — |
| @okfit/engine | dependency | added | — | 0.1.0 |

[#28][#28]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#28]: https://github.com/spencerbeggs/okfit/pull/28

## 0.2.0

### Features

- First usable release of `@okfit/cli`: the `okfit` command line for OKF v0.2 bundles, built on `@okfit/core` and `@okfit/profiles`.

```bash
pnpm add -D @okfit/cli
okfit validate
```

#### `okfit validate`

- Loads the config, loads the bundle, runs conformance and lint checks, runs the resolved profile's own checks, and renders every diagnostic — one line per diagnostic to stdout (`<file>:<line>:<col> <severity> <code> <message>`, or `(bundle)` for a bundle-level diagnostic), then a summary line to stderr. `--skip-provenance` skips the `generated-at-drift` lint's git tier for a single run without touching the project's `[lint]` table.

#### `okfit init`

- Scaffolds a fresh bundle — a thin `.config/okfit.toml`, the bundle's `index.md` files, a `project.md` stub, and an initial `log.md` entry — then self-validates the result and exits with `validate`'s own exit code. It never overwrites: if any target path already exists, nothing is written and the command exits `3`. `--profile <name>` picks which profile to scaffold.

#### `okfit context`

- Prints the resolved project root, bundle root, config path, profile, and vocabulary without loading the bundle — cheap enough to call on every session or every in-bundle write.

#### `okfit verify`

- Appends one attestation, `{ by: human:<id>, at: <now> }`, to a concept's `verified` list and writes the file back atomically. The actor is always your own resolved git identity; existing entries are never touched. `--at <iso>` records a different instant; `--dry-run` prints what would be written without touching the file. This is a human-run command — no agent, hook, or MCP tool ever invokes it.

#### `okfit sync`

- Regenerates every derived-content family in one command: `generated.at` per concept (computed from git history), `index.md` for every directory that holds a concept, and `log.md` (the root log, curated prose topped up by date). Runs all three modes in order unless narrowed with one or more `--only` flags; `--dry-run` computes every result and writes nothing.

#### Exit codes and JSON envelopes

- A consistent exit-code contract across every subcommand — `130` interrupted, `64` usage error, `3` infrastructure failure, `2` conformance errors, `1` lint or profile errors, `0` otherwise, higher always winning. `--format json` on `validate`, `context`, `verify`, and `sync` prints one machine-readable envelope per command (`JsonEnvelope`, `ContextEnvelope`, `VerifyEnvelope`, `SyncEnvelope`) to stdout, with warnings and summaries kept on stderr.

#### Config discovery

- With no `--config` flag, `okfit` walks upward from the project root checking `.okfit.toml`, `okfit.toml`, then `.config/okfit.toml` in each directory, then falls back to the XDG, OS-native, and system config tiers. `--config <file>` bypasses discovery entirely and is a hard failure if the path does not exist. [#16][#16]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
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
| @okfit/profiles | dependency | updated | 0.0.0 | 0.1.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!
