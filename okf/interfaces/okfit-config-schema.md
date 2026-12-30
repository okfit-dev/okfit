---
type: Interface
title: okfit config file schema
description: The .config/okfit.toml schema, its discovery order, the local override file, the keys that describe a bundle set, and the defaults every key falls back to when unset.
x-okfit-kind: config
resource: ../../packages/core/src/OkfitConfig.ts
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
tags:
  - architecture
verified:
  - by: human:spencer
    at: 2026-09-24T00:18:12.265Z
  - by: human:spencer
    at: 2026-10-11T15:55:11Z
  - by: human:spencer
    at: 2026-10-11T17:15:28Z
  - by: human:spencer
    at: 2026-10-11T22:01:13Z
  - by: human:spencer
    at: 2026-11-05T22:58:34Z
  - by: human:spencer
    at: 2026-11-23T22:13:15Z
  - by: human:spencer
    at: 2026-11-24T02:55:14Z
  - by: human:spencer
    at: 2026-11-24T06:53:02Z
  - by: human:spencer
    at: 2026-11-24T14:56:24Z
  - by: human:spencer
    at: 2026-11-24T22:21:07Z
  - by: human:spencer
    at: 2026-11-25T02:05:49Z
  - by: human:spencer
    at: 2026-11-25T13:30:01Z
  - by: human:spencer
    at: 2026-11-26T06:31:52Z
  - by: human:spencer
    at: 2026-11-27T22:16:13Z
  - by: human:spencer
    at: 2026-11-30T20:00:57Z
  - by: human:spencer
    at: 2026-12-03T23:14:35Z
  - by: human:spencer
    at: 2026-12-22T19:28:53Z
  - by: human:spencer
    at: 2026-12-23T03:55:33Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-23T18:30:05Z
  - by: human:spencer
    at: 2026-12-23T22:36:54Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-26T22:57:57Z
  - by: human:spencer
    at: 2026-12-27T04:03:24Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-27T15:41:36Z
  - by: human:spencer
    at: 2026-12-27T17:34:59Z
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
x-okfit-integrity:
  generated:
    body: 5dd932b649f24207
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 41afea0742a57690
    resources:
      '../../packages/core/src/OkfitConfig.ts': 119d3a6344db113f
---

# okfit config file schema

## Discovery order

An explicit `--config <path>` is statted before any layer is built and, if
present, is the only source — no upward walk, no XDG probe. Otherwise
discovery proceeds tier by tier:

1. **Project** — each directory from the discovery start up to the root of
   the repository that holds it (the nearest directory with a `.git` entry,
   a directory or a file, whoever owns it) is checked for `.okfit.toml`,
   then `okfit.toml`, then `.config/okfit.toml`; the first file found wins.
   A config above the repository is never found. Outside a repository the
   walk goes on to the filesystem root and so reaches `$HOME`: there a
   `~/.config/okfit.toml` (or `~/okfit.toml`, `~/.okfit.toml`) is a
   project-tier file that shadows the user tier below and anchors the
   directory to `$HOME`.
2. **XDG** — `$XDG_CONFIG_HOME/okfit/config.toml` and `$XDG_CONFIG_DIRS`.
3. **Native** — `~/.config/okfit/config.toml`, or the platform-native
   directory: `~/Library/Application Support/okfit/config.toml` on macOS,
   `%APPDATA%\okfit\config.toml` on Windows.
4. **System** — `/etc/okfit/config.toml` on Linux and macOS; nothing on
   Windows.

| Winning source | Anchor |
| --- | --- |
| `<dir>/.okfit.toml` or `<dir>/okfit.toml` | `<dir>` |
| `<dir>/.config/okfit.toml` | `<dir>` (parent of `.config`) |
| `--config <p>` where `basename(dirname(p)) === ".config"` (any file name) | `dirname(dirname(p))` |
| `--config <p>`, any other shape | `dirname(p)` |
| resolver `"xdg"`, `"native"`, `"system"` | `cwd` |
| nothing found | `cwd` |

## The local config file

When the winning source is a project file, or the file `--config` names, okfit
also reads its git-ignored `.local.toml` sibling and folds it over the project
file as a project-tier overlay: `.okfit.toml` gives `.okfit.local.toml`,
`okfit.toml` gives `okfit.local.toml`, `.config/okfit.toml` gives
`.config/okfit.local.toml`, and `--config custom.toml` gives
`custom.local.toml`. Only that one file is read. Tables merge by key and arrays
and scalars replace; no key is closed to it, and the profile applies to the
merged result. The local file may be partial: an entry may override only some
keys of a project entry (`[checkouts.x] access = "read"`), because the two
documents are merged first and the merged document is what the schema checks.
An entry only the local file declares must be complete. The project file must
still be valid on its own. A user, XDG, native or system winner has no local file, the
local names are never part of the upward walk, and a mounted bundle's own config
has none. `--no-local` (every command that reads config) skips it. A local file
that cannot be read fails the run naming the path; one that does not decode (or
whose merge with the project file does not) is a malformed config naming the
local file. The JSON `config_sources` array and `--verbose` list every
loaded file with its tier (`project`, `local`, `user`, `system`). `okfit init`
adds the three names to `.gitignore`, and `config-local-tracked` warns when git
tracks the file. See [The local config file is a project-tier
overlay](../decisions/local-config-file.md).

## Schema shape

`OkfitConfig` is a `Schema.Struct` with every key `Schema.optionalKey`
except `extensions`; config can only tighten what the spec requires, never
loosen it (`packages/core/CLAUDE.md:32`).

## Keys that describe a bundle set

Every key below is optional, so an existing config loads unchanged and the
schema label stays `1.0`. A name (the key of `bundles`, `checkouts` or
`references`, and `[bundle] name`) is a lowercase letter then lowercase
letters, digits or hyphens, two to 32 characters, and not a reserved URL scheme
([the terms](../decisions/bundle-set-terms.md)). A `repo` is `owner/name`
(GitHub) or a git URL, compared after normalizing. Every path in a config
resolves against that config's project root.

| Key | Meaning |
| --- | --- |
| `repo` | The consumer's own repository; falls back to the `origin` remote of the project root. A reference to it resolves to the project root. |
| `[bundle] name` | The `[bundle]` bundle's name; default the base name of its directory, cleaned of line breaks, control characters, bidi controls and TAG characters (`okf` when nothing is left). |
| `[bundle] access` | `"read"`, the only value: the bundle whose root holds this `okfit.toml` is read-only wherever another project mounts it, whatever that project says, and so is any directory inside it that such a project declares as a bundle. Absent means no ceiling. It does not hold the repository the bundle lives in ([the rule](../decisions/bundle-access.md#a-bundles-own-ceiling)). It is read from the mounted copy's working tree. In a user-level config, a local file or a config whose bundle is at another path it does nothing and is `config-misplaced-key`. |
| `[bundle_set] discover` | Globs, relative to the project root (for a config at `.config/okfit.toml`, the directory that holds `.config`, not `.config` itself), naming the `okfit.toml` of each bundle the repository holds. |
| `[bundles.<name>]` | A bundle declared directly: `path`, optional `access`, optional `private` (default `false`; see [below](#private-bundles)). Every bundle other than `[bundle]` carries its own `okfit.toml`. |
| `[checkouts.<name>]` | A repository present here: `repo`, `path`, optional `kind` (`submodule`, `clone` or `path`; default `path`), `url` (where to fetch from), `bundles` (which of its bundles to take; default every one its root config discovers, and a code repository's own), `access` (default `read`), `trusted` (default `false`: whether the plugins that a bundle in it declares may run), `private` (default `false`: `true` makes every bundle in it [private](#private-bundles)), `purpose`, `layout`, `start_here`. |
| `[plugins.<name>]` | A plugin the bundle takes types, tags, styles, codes, checks or its profile from; see [below](#pluginsname). |
| `load_plugins` | `false` keeps every declared plugin off. Absent means they load. See [below](#load_plugins). |
| `[references.<name>]` | What `<name>:` means in this bundle: `repo`, and an optional `path`, a relative directory inside that repository (no leading `/`, drive letter, backslash, `.` or `..` segment). |
| `[contribute]` | How to contribute to a knowledge repository: `flow` (`pull-request` or `push`), `branch`, `merge` (`auto-squash`, `squash` or `none`), `signed`, `needs_approval`. `okfit bundles submit` reads it from a checkout's root config (`CheckoutEntry.contribute`). |
| `[submit]` | How `okfit bundles submit` behaves for this project: `sign` (boolean), sign submitted commits even when the knowledge repository does not require it. |
| `[settle]` | How `okfit bundles settle` behaves for this project: `sign_in_background` (boolean, absent means `true`), whether a background monitor may make signed commits; `false` leaves work that needs a signature for the foreground. |

A key named `constructor`, `prototype` or `__proto__` is ordinary data: the config merge of a project file and its local
file keeps it as an own key, and okfit reads name-keyed tables by own property, so `[checkouts.constructor]` or a type,
tag, field or value named `prototype` behaves like any other name. A checkout, bundle or reference named `__proto__` is
refused by the name rule (the underscore) as a malformed config, and a top-level `[__proto__]` table is an unknown key
(a warning). A checkout's own root config is read as a single file.

A checkout's optional `url` is where its repository is fetched from when that is not the https URL derived from `repo`: an ssh or scp address, a mirror, GitHub Enterprise, a local path (a relative one resolves against the project root) or a `file://` URL. `repo` stays the identity references resolve against and what reports show; reports say only that a `url` is set (`url_set`), never its value, because it may carry credentials. It may not be empty, hold a control character, start with `-` or use the `ext::` and `fd::` transports; nothing else is checked. The git-ignored local config may set it on a `clone` checkout (the clean way to say "I use ssh") but never on a `submodule`, whose URL is committed in `.gitmodules`; a `url` on a submodule in the project config is written verbatim into that committed file, so it must not carry credentials.

Which file each belongs in:

| File | Keys |
| --- | --- |
| The consumer's config (committed) | `repo`, `[bundle]`, `[bundles]`, `[checkouts]` (`trusted` included), `[bundle_set]` (a knowledge repository also keeps it in its root config), `[submit]`, `[settle]`, `[plugins]`, `load_plugins` |
| The local file (ignored) | any key, `[submit]` and `[settle]` included; typically a checkout or bundle private to one machine |
| A mounted bundle's own `okfit.toml` | `[bundle]` (`path = "."`, `profile`, `non_concepts`, `access`, `style`), `[lint]`, `[markdown]`, `[overrides]`, `[types]`, `[tags]`, `[actors]`, `[lifecycle]`, `[concepts]`, `[references]`, `[plugins]`, `load_plugins = false` |
| A knowledge repository's root `okfit.toml` | `[bundle_set]`, `[contribute]` |

`bundles`, `checkouts`, `repo`, `submit` and `settle` in a mounted bundle's own config, and `bundle_set` and `contribute` outside a knowledge repository's root config, are ignored, as are `[markdown] files`, `exclude` and `custom_rules` in any config but the project's own and its local file, with `config-misplaced-key` ([which config governs](../decisions/config-authority.md)). The default `bundle.path` of `okf` applies only when the config declares no `[bundles]`, no `[checkouts]` and no `[bundle_set]`, so a knowledge repository's root config has no bundle of its own. A bundle's access is the narrowest of its `[bundles.<name>]` `access` (default `read-write`) and the `access` of every `[checkouts.<name>]` (default `read`) whose real directory contains the bundle, however its path is spelled, and `read` when the bundle's own config says so under `[bundle]`; the own `[bundle]` is read-write only when no checkout contains it ([Access is read or read-write](../decisions/bundle-access.md)).

### Private bundles

`private = true` on `[bundles.<name>]` or `[checkouts.<name>]` says that a public file of this project must not name the
bundle's concepts ([what marks a bundle private](../decisions/private-bundles.md)). A private checkout makes every bundle in it private, whichever
entry declared the bundle. Any `true` wins: `false` in another entry, in the local file or in the mounted repository's own
config does not undo it, and the local file may add it. `[bundle]` has no such key. The key changes no access and hides
nothing from an agent; `private-concept-named` is what reads it.

A checkout's `[bundle_set]` and `[contribute]` are read only from `okfit.toml` at the checkout's top level, and a mounted bundle's governing config is `<bundle>/okfit.toml`. A checkout of a code repository also gives [the bundle that repository has at home](../decisions/config-authority.md). Its project config, the first of `.okfit.toml`, `okfit.toml` and `.config/okfit.toml`, names and governs that bundle. The bundle is always read-only here, so `access = "read-write"` on such a checkout does not reach it and is `config-misplaced-key`. A checkout is another repository's content, held by one rule: a symbolic link that physically lives inside a declared checkout may not lead outside that checkout, and a symbolic link that lives anywhere else belongs to the consumer and is followed. A bundle directory, an `okfit.toml` or a nested `[checkouts.<name>] path` that goes through such a link is not read, and the bundle (or the nested checkout) is `invalid` ([a bundle's project root is its own](../decisions/per-bundle-project-root.md)).

## `[plugins.<name>]`

A plugin is a module that defines types, tags, styles, codes, checks and profiles ([the plugin contract](plugin-contract.md)). Declaring one is trusting it: okfit then runs its code with your permissions ([why](../decisions/declared-plugins.md)).

```toml
[plugins.recipes]
package = "@acme/okfit-recipes"
version = "1.2.0"

[plugins.house-rules]
path = "tools/house-rules.ts"
types = ["Memo"]

[bundle]
path = "okf"
profile = "recipes/cookbook"
style = "house-rules/plain"
```

`<name>` is the plugin's own name; a plugin declared under another name is refused. It is lower case, two to 32 characters, and not a [name okfit keeps](plugin-contract.md#names-ids-and-codes).

| Key | Meaning |
| --- | --- |
| `path` | The module, a `.ts`, `.mts`, `.js` or `.mjs` file, relative to the project root and inside the repository. It may not be absolute. Set this or `package`, never both |
| `package` | An npm package. okfit looks for it in `node_modules`, from the project root up to the repository root, then in its own cache. Add it with the project's package manager, or run [`okfit plugins install`](cli-commands.md#okfit-plugins-install) |
| `version` | With `package`: the exact version, such as `1.2.0`. The package okfit runs must have it. Left out, the project's own lock file decides, and `okfit plugins install` cannot download the package. Ranges and tags are refused |
| `registry` | With `package`: the `http` or `https` URL of the registry `okfit plugins install` downloads it from. Left out, your own npm settings decide. It may hold no user name, password, query or fragment: credentials stay in your own npm settings |
| `types`, `tags` | Names the plugin defines, to use beside the profile of another plugin. The profile of the plugin itself brings its own |

Every declared plugin that loads gives its checks, its codes and its styles, whichever profile the bundle has. Its types and tags count only when they are listed here or when the bundle's profile brings them. The order in which definitions merge, each over the one before: okfit's defaults, the types and tags listed from other plugins, the profile, the project's config, its local file.

A later config layer that declares a plugin replaces the whole table of the earlier one. So a local file can point a plugin at a file of your own while you work on it. `[plugins]` counts in a project's config, its local file and the config of a mounted bundle. In a user-level or system config it is ignored and is `config-misplaced-key`.

### `[bundle] profile`

A string, by default `"software-project"`:

- a bare name is a profile okfit ships, today `"software-project"` alone;
- `"<plugin>/<profile>"` is a profile of a declared plugin;
- `"none"` is no profile.

A bare name okfit does not ship is a warning on stderr. When a declared plugin has a profile of that name, a `config-unknown-key` finding says what to write. So does a `"<plugin>/<profile>"` whose plugin is not declared or has no such profile. In each case the bundle validates against the defaults.

### `load_plugins`

`false` in the project's config or its local file keeps every declared plugin off, and every module of [`[markdown.custom_rules]`](#markdowncustom_rulesid). In a user-level or system config it does so in every project on the machine, under `--config` and `--no-local` too. In a mounted bundle's own config it keeps off the plugins that bundle declares. `true` changes nothing: it never undoes a `false`. The plugin okfit ships always loads.

Outside any git repository, a config found in a directory above the one okfit looks in runs no plugin either. Run okfit in the directory that holds the config, or name it with `--root` or `--config`.

## `[types.<Name>.shape]`

A type may declare the shape of its concepts' bodies: the sections at heading
depth 2, their order and what each must hold. Core declares no shape. The
software-project profile declares one for ten of its types and sets the six
codes the check emits to `off`, so under it nothing is reported, for a shape of
your own either, until the config sets a `shape_*` key in `[lint]` or in an
override ([why](../decisions/profile-shapes.md)). The keys of the table, all
optional:

| Key | Default | Meaning |
| --- | --- | --- |
| `sections` | none | The declared sections, a table keyed by section id (`[types.<Name>.shape.sections.<id>]`). An id is lower-case words joined by hyphens. |
| `order` | `[]` | Section ids: the relative order of the listed sections when they are present. An id that names no section is set aside. |
| `lead` | `"optional"` | `"required"` when text must sit under the title before the first section. |
| `extra_sections` | `"allow"` | `"forbid"` reports a section the shape does not declare. |

The keys of one section:

| Key | Default | Meaning |
| --- | --- | --- |
| `heading` | none | The heading text: matched by slug, so case and punctuation do not matter, and quoted in messages. Needed once the layers are merged; a section that never gets one is set aside. |
| `aliases` | `[]` | Other heading texts that count as this section. |
| `required` | `true` | Whether the section must be present. |
| `allow_empty` | `false` | Whether a present section may hold nothing. |
| `contains` | `[]` | Kinds of block it must hold: `ordered_list`, `unordered_list`, `list` (either kind), `table`, `code_fence`. |
| `min_links` | `0` | How many links it must hold. |
| `min_words` | none | How many words it must hold, at least 1: those of its paragraphs and list items, subsections included, with a code span as one word. Headings, tables, code blocks, blockquotes and images hold none. An empty section is `allow_empty`'s to judge. |
| `role` | none | `"procedure"` or `"explanation"`: data for later style rules. Nothing checks it. |

A type with no scaffold body of its own takes one from its shape: `okfit new`
writes the title, then the heading of each required section, in order, and leaves
each empty. `okfit context` prints the shape as okfit reads it, and says which
parts of the declaration have no effect.

A section's subsections count as its content. A `heading` or alias that holds a
control character (a line break included), a bidi override, a zero-width space or another
invisible character is refused at decode, and the message shows a marker in place of the
character. The joiners and direction marks that Persian, Indic and emoji text need are allowed.

Layers merge key by key, so a later layer may change one key of a section and
keep the rest; a list (`order`, `aliases`, `contains`) replaces the whole list.
`shape = false` turns the type's shape off at that layer. A table in a layer
above a `false` starts from nothing: it stands alone and none of the sections
below the `false` comes back, whatever order the files are merged in.

A misspelt key of a shape table or of a section is ignored and reported as `config-unknown-key` with its dotted path (`types.Decision.shape.sections.context.requred`), from whichever config file holds it; a misspelt table is named once, without what is under it. A type of a plugin may carry a `shape` too, and there an unknown key refuses the plugin.

## `[bundle] style`

A writing style is a list of rules about how the prose of a bundle is written. Plugins supply the styles, and this key selects one:

```toml
[bundle]
path = "okf"
style = "house/docs"

[plugins.house]
path = "tools/house.ts"
```

| Value | Meaning |
| --- | --- |
| `"none"` | The default. No style is selected, and no style code reports anything |
| `"<plugin>/<style>"` | A style of okfit's plugin or of a plugin the config declares, whichever plugin the profile is of |
| `"<style>"` | A style of the profile's own plugin, or else one okfit ships |

okfit ships one style, `plain`, whose full name is `okfit/plain`. It is okfit's own advice and follows no published standard. No profile can select a style, because a profile sets nothing in `[bundle]` but `non_concepts`.

A config selects a style and never defines one. To change a rule, or to add a word, write a plugin whose style extends the one you want: [the keys](plugin-contract.md#writing-styles), and [an example](../../packages/sdk/README.md). A `[styles]` table is not read. It is `config-unknown-key`, and the message says what to do instead. A `style` that names no style is `config-unknown-key` too, and selects nothing.

The selected style turns on the codes its rules need ([the three codes](#style-avoid-style-sentence-length-and-style-paragraph-length)). A mounted bundle's style is the one its own config selects. It is never the consumer's, and it changes no other bundle.

`okfit style` prints the rules of the selected style and looks one up ([the command](cli-commands.md#okfit-style)). `okfit context` prints the style's name, its limits and its groups.

## `[overrides.<id>]`

An override sets severities for some of the files. The id is a name of your choice: a lowercase letter, then
lowercase letters, digits or hyphens, up to 64 characters in all.

| Key | Meaning |
| --- | --- |
| `files` | Globs relative to the project root of the config that holds them (for a mounted bundle's own config, that bundle's root). An entry that starts with `!` leaves files out, whatever its place in the list, and at least one entry must not. An empty entry, or a `!` alone, is refused. |
| `kinds` | Kinds of file: `concept`, `index` (an `index.md`), `log` (a `log.md`), `bundle-file` (a file of the bundle that is none of the others) and `file` (a Markdown file outside every bundle, [`[markdown] files`](#markdown-files-and-exclude)). |
| `lint` | The same table as `[lint]`, sub-tables included. |
| `markdown` | The same table as [`[markdown]`](#markdownrulesid). |

Paths in `files` are written without a leading `./` and without a trailing `/`: `okf/generated/**` selects what a directory
holds, and `./okf/generated/**` and `okf/generated/` select nothing. A wildcard does not match a segment that starts with a
dot, so `**` selects nothing in a bundle at `.okf`. Name the segment: `.okf/**`.

`okfit mv` does not change these globs. After a move, check any override that named the old path: `override-unmatched`
reports it only when its globs match no file any more.

With both `files` and `kinds`, a file must match both. With neither, the override applies to no file and
`override-unmatched` says so. That is not a decode error, because the local file may add `lint` to an id whose `files` are
in the project file.

```toml
[lint]
broken_links = "error"

[lint.markdown]
default = "warn"

[overrides.generated]
files = ["okf/generated/**", "!okf/generated/keep.md"]

[overrides.generated.lint]
broken_links = "info"

[overrides.generated.lint.markdown]
default = "off"
```

A code's severity at a file, from the lowest to the highest:

1. the code's default;
2. the profile's `[lint]`, the project file's, then the local file's;
3. each `[overrides.<id>.lint]` that selects the file, in the order of the ids (plain code-unit order): the last one that
   sets the code wins.

So a profile's override beats a general `[lint]` key of the project. The project changes it by writing the same id, since
tables with one id merge across the layers key by key; a list (`files`, `kinds`) replaces the whole list.

A finding about no file (one about the config) takes the severity with no override, and so does a finding of the bundle set
itself. The one exception is a check of the whole bundle that itself fails. When its codes are `off` with no override and an
override turns one on, the check runs, and its failure is reported as an `error`: hiding a check that failed would be worse.
`unknown-type` stays off while no type is declared, whatever an override says, and a conformance error has no
severity to set.

## `[markdown] files` and `exclude`

`files` is a list of globs, relative to the project root, of Markdown files outside every bundle that `okfit lint` also judges, by
the `markdown/*` rules, [`hard_wrapped_paragraph`](#hard_wrapped_paragraph) and nothing else ([the repository scope](../decisions/repository-scope.md)). Without it no such file is
read. `exclude` is a list of globs that take files out again.

```toml
[markdown]
files = ["*.md", "docs/**"]
exclude = ["docs/generated/**"]
```

- Only `.md`, `.markdown` and `.mdx` files count, and none in a bundle, in a declared checkout, in `.git`, in `node_modules` or behind a
  link. In a git repository, an ignored file does not count either.
- A glob that is absolute, empty or leads out of the project is refused, as is an empty `files`. No entry takes a `!`.
- The levels are those of `[lint.markdown]`, the settings those of `[markdown.rules.<id>]`, and an override reaches these files by
  `files` or by `kinds = ["file"]`.
- Only the project's own config and its local file may set them; a profile may not.

## `[markdown.rules.<id>]`

The settings of one Markdown rule, keyed by the rule's name as its code spells it (`[markdown.rules.line-length]`). The
settings are markdownlint's own, by its names (`line_length`, `allowed_elements`). The table is kept as written and okfit
does not check it, so a misspelt rule or setting does nothing and is not reported. Whether a rule reports, and how, is
set in `[lint.markdown]`: `enabled` and `severity`, which markdownlint reads in this table, are ignored here.

Some settings are, or become part of, a regular expression (`front_matter_title`, `ignored_pattern`, a heading of
`required-headings` that starts with `%`, the `punctuation` of `no-emphasis-as-heading`), and
[a bad one can hang the run](../limitations/markdown-rule-patterns.md).

`okfit context` and the MCP server's `describe_vocabulary` list the rules that are on, with their settings. A name that is no rule, here or in `[lint.markdown]`, is `config-unknown-key`. A rule written by its number is told the name to use (`MD013 is written "line_length"`). When the config names modules of its own rules, okfit cannot tell a misspelt name from one of theirs, so it reports only the numbers.

A rule's settings at a file are this table, then the `markdown.rules` table of each override that selects the file, in the
order of the ids. Each merges over the one before it key by key, and a list replaces the whole list. So an override
that sets one key of a rule leaves the rule's other settings as they were.

## `[markdown.custom_rules.<id>]`

A module of the project's own Markdown rules.

```toml
[markdown.custom_rules.house]
module = "lint/house.mjs"
files = ["docs/**/*.md"]

[lint.markdown]
no_todo = "warn"
```

- `module` is a path relative to the project root, inside it, to an ES module (`.js`, `.mjs`, `.ts` or `.mts`). It exports one or more rules, each an export or in an exported array: a `LintRule` of `@effected/markdown-lint`, or a plain object with its `names`, `description`, `tags` and `check`.
- `files` is a list of globs, relative to the project root, of the files its rules judge. Both keys are required. An id is lower case letters, digits and hyphens.
- A finding has the code `markdown/<alias>`, where the alias is the rule's first name that a code can spell. Levels, `[markdown.rules.<alias>]`, overrides and suppression comments work on it as on a built-in rule. A rule is `off` until `[lint.markdown]` names it or sets `default`, and while no level can switch on a rule that is not built in, no module is read.
- The rules judge the project's own bundle and the files of [`[markdown] files`](#markdown-files-and-exclude), not a mounted bundle. Only the project's own config and its local file may name a module; a plugin may not.
- A name that a built-in rule has, or a rule of another module, refuses the whole module. The modules are read in the order of their ids, so the first one keeps the name.
- The module is code, and naming it here runs it, as [declaring a plugin](../decisions/declared-plugins.md) does. What keeps every plugin of the project off keeps it off too: `load_plugins = false`, or an editor workspace that is not trusted. It is then never imported.
- A rule that throws gives one `markdown/<alias>` finding on that file, and every other rule goes on. A rule that never returns cannot be stopped, because a rule is a plain function.
- A fix a rule offers is a suggestion. `okfit lint --fix` does not write it.

## Defaults

The `DEFAULTS` literal has no `okf_version`: the key is the version `okfit
init` writes (and `okfit sync` writes into a root index that declares none),
and a bundle's own declaration decides how it is read. Leaving it out keeps a
change to the spec constant `OKF_SPEC_VERSION` (`"0.3"`) from silently moving
an undeclared bundle to v0.3 resolution; `init` falls back to the constant
when the config sets nothing. The rest: `bundle: { path: "okf",
profile: "software-project" }`; `concepts: { required: [], tags: {
required: [] } }`; `lifecycle: { default_stale_after: Duration.days(90) }`
(written `"90d"` in TOML); `actors: { humans: [] }` (`humans` is an array of `ActorPattern`: ids or `*`/`?` globs, never emails; a non-empty list is an allowlist for `okfit verify`); `types`, `tags`, and
`extensions` all start empty, before a profile merges its own vocabulary
in.

## `[bundle] non_concepts`

`non_concepts` is an optional list of globs, relative to the bundle root, of
the `.md` files allowed to have no frontmatter or no `type`. `DEFAULTS` has no
value for it, so core guards nothing by itself, and a glob that does not
compile, or whose `[` or `{` never closes, fails config decode (write `'\['`
in single quotes or `"\\["` in double quotes in TOML). The software-project profile sets it to
`**/README.md`, `**/AGENTS.md`, `**/CONTRIBUTING.md` and `**/SKILL.md`; an
empty list allows none. A listed file still draws `type_missing` or
`frontmatter_missing`. See [Markdown that is not a concept is skipped, not an
error](../decisions/non-concept-markdown-is-skipped.md).

A config that fails decode is reported as `malformed config <path>: <key>:
<reason>` (for example `lint.missing_index: Expected "off" | "info" | "warn" |
"error"`): it names every failing key (`bundle.non_concepts[0]` for a list entry) when it fails schema decode (a TOML syntax error keeps the parser's message) and its reason, one entry per key, separated by `;`, so one run lists all of them.

## Lint severities

The seventy-seven lint codes (the twenty-eight below, the ten that OKF v0.3 support added, listed after them, `non_concept_unlisted`, the three described after it, `scaffold_invalid`, `override_unmatched`, `path_hidden_character`, the five about a plugin, the two about a module of Markdown rules, the seven `shape_*` codes, the three `style_*` codes, `hard_wrapped_paragraph`, `cited_concept_missing`, `resource_changed`, the two about suppression comments, `secret_detected` and the nine bundle-set codes, all in this section): `broken_links`, `missing_index`,
`footnote_source_unknown`, `footnote_undefined`, `log_frontmatter`, `config_unknown_key`,
`walk_unreadable` (a directory could not be read while walking, or a `.md` path is not a regular file: a FIFO, a socket or a device, itself or through a link that stays inside the bundle, which okfit never opens), `read_changed` (a file was replaced while it was being read, so it is omitted from that load: try again; output derived from the changed file is held back), `generated_at_drift`, `source_resource_missing`, `generated_missing`,
`surface_unmatched`, `verified_before_change` and `verified_drift` default `warn`;
`resource_untracked` defaults `warn` and `resource_ignored` defaults `error` (issue #279;
see below); `unknown_type`, `required_key_missing` (a key written as null, `""` or `[]` is reported as "is empty", an unwritten one as "is missing"), `field_value_unknown` (an empty value is absent, not unknown), `require_verified_unmet` (no `verified` entry at all),
`family_invalid` (since OKF v0.3 support only okfit's own `x-okfit-integrity` family, named for the reason in [okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md); every other malformed family reads key by key and raises one of the warnings below instead), and `computation_runtime_missing` (whenever the decoded `runtime` is absent, including a present but unreadable one) default `error`;
`actor_prefix_unknown`, `legacy_timestamp`, and `stale` default `info`;
`actor_email` (an actor contains `@`) and `verified_actor_unknown` (a verifier matches no entry of a non-empty `[actors].humans`) default `warn`, as does `verified_drift` when the bound verifier has left the list;
The ten codes added for OKF v0.3 default `warn`, except `resource_outside_project`, which is `info`: `index_metadata_invalid` (the root `index.md` carries an `okf_version` that is not a quoted `<major>.<minor>` string, or a non-string `title`, `description` or `license`), `entry_ignored` (a `sources`, `verified`, `generated` or `parameters` entry lacks a required key or has one okfit cannot read, so the entry is ignored), `value_malformed` (a defined value cannot be read in its shape and is read as absent; a malformed `stale_after` reads as `malformed`), `value_unknown` (a `status` outside `draft`, `stable` and `deprecated` is kept and the concept is not read as current knowledge), `frontmatter_missing` and `type_missing` (the `.md` file is not a concept and is skipped; they were conformance errors in OKF v0.2), and `symlink_escape` (a bundle file or directory is a symbolic link out of the bundle root, or one that cannot be resolved (dangling, a loop, an unreadable target), and is not read or walked). The other three are `resource_outside_project` (default `info`, described below), `superseded_by_orphan` (a concept carries `superseded_by` but its status is not `deprecated`) and `superseded_by_unresolved` (a deprecated concept's `superseded_by` resolves to an asset, an external value or the concept itself; a missing target stays `broken_links`). `actor_prefix_unknown` accepts `team:` and also checks `sources[].author`. The config schema label stays `1.0`; the keys are additive and the document has not been catalogued.
`non_concept_unlisted` (default `warn`) is an okfit opinion, not OKF conformance (§3.2 allows such files): it reports a `.md` file that `frontmatter_missing` or `type_missing` skipped and that no glob of `[bundle] non_concepts` matches. It is silent while `non_concepts` is absent.
`computation_missing` (default `warn`) reports an Attested Computation concept with no computation: no `computation` value (an empty or null `computation:` counts as absent) and no computation in the body under the bundle's declared reading (under 0.3 a fenced block in the `Computation` section at any heading level; under 0.2 a non-empty depth-one `Computation` section). `config_okf_version_stale` (default `warn`, bundle-level) fires when the config sets `okf_version` and the root index declares a different one, compared as versions when both parse and as strings otherwise; its message names the config file that sets `okf_version`, or says "the config" when no file is known, and when the root index's version does not parse it asks to correct `index.md` instead of offering that value (#499), and `--fix` never edits the config. `generated_at_future` (default `warn`) fires on a concept whose `generated.at` is more than five minutes later than now, because no verification can count against it (OKF 0.3 §5.3) and a single `okfit verify <id>` refuses it (a selection skips it); the message says `okfit sync` re-stamps it, or, when a verification dated between now and the stamp would then count, that sync will not and a human must correct `generated.at` or that verification.
`scaffold_invalid` (default `warn`, bundle-level) reports a type whose scaffold cannot be built, so `okfit new` cannot make that type: a template or a derived piece (a required key, `title`, `description`) names an option the scaffold declares none for. It reads the same scaffolds `okfit context` lists, one finding per type, its message the failure `okfit new` would give (one plain line, hidden characters written as markers), no file and no range. A profile may not set its default (it is a code about the config, not about a bundle's content); the project's `[lint]` can.
`override_unmatched` (default `warn`, bundle-level, never a profile's to default) reports each glob of an [override's](#overridesid) `files` that matches no file of the bundle, and an override with neither `files` nor `kinds`; the finding is about no file. Each glob is judged alone, a `!` entry is not judged, and an `index.md` that a directory owes counts as a file, since `missing_index` reports at its path. An override whose `files` are the profile's is not judged, since the project did not write those globs: it stays so when the project adds `kinds` or `lint` to that id, or repeats the profile's `files` exactly.
`resource_changed` (default `info`, never a profile's to default) reports a cited file whose content changed since a human verified the concept. The finding is at the value that cites the file, and it never quotes the file. The concept stays `current`: see [changed code is its own signal](../decisions/cited-code-changed-signal.md). Nothing is reported for a file that could not be read or that has no recorded digest. The check does not run on a keystroke in the editor.
`path_hidden_character` (default `warn`, bundle-level, never a profile's to default) reports a file or a directory of the bundle whose name holds a character a reader cannot see, so it can look the same as another name. What counts is the rule `okfit new` holds a file name to: control characters, zero-width characters, direction marks and overrides, joiners, variation selectors, tag characters and private-use characters. It is stricter than `markdown/no-invisible-characters`, so an emoji joined from several is reported in a name and not in a text. An accent is no hidden character, composed or decomposed, and neither is any other script. A directory is reported once, not again for each file in it. The message shows the character as a marker (`<U+200B>`), and the finding is about no file, because a finding's `file` would carry the character raw; so an override by `files` does not reach it. A run over named files reports it when the path of one of them holds the name. The names are those of the files okfit walks: a directory with no file in it is not reported.
`plugin_not_loaded` (default `info`, never a profile's to default) is the finding on the config that declares a plugin when plugins may not run there. It names the plugin and says what keeps it off, and what to change when that is a checkout. See [what keeps a plugin from running](../decisions/declared-plugins.md#what-still-keeps-a-plugin-from-running).
`markdown_rules_skipped` (default `info`, never a profile's to default) is the finding on the config file that names a [module of Markdown rules](#markdowncustom_rulesid) that was not imported, because plugins are off for the project; it says what turned them off. `markdown_rules_unloadable` (default `error`, never a profile's to default) says that one did not load, was refused for what it exports, or changed while it was loading. When rules of the module had loaded before in the same process, as in an editor, those stay in force and the finding says so.
`plugin_unloadable` (default `error`, never a profile's to default) says why a declared plugin did not load: the module or the package is not there, is another version than the declared one, lies outside the repository, is over its size bound, failed to import, or is no valid plugin of that name. `plugin_contract_unsupported` (default `error`, never a profile's to default) is a plugin written for a contract this okfit does not support. The finding is on the config that declares the plugin. A bundle whose profile is of a refused plugin validates against the defaults.
`plugin_definition_clash` (default `warn`, never a profile's to default) reports a type or a tag that two sources define: the profile and a plugin's `types` or `tags` list, or the lists of two plugins. The profile's definition is used, else that of the plugin whose name sorts first.

A code of the `markdown` family (`markdown/<alias>`) is set in `[lint.markdown]`, by its name with each hyphen written as an underscore. `default` in that table sets every code of the family that has no key of its own there; a code that nothing sets is `off`, except okfit's own `markdown/no-invisible-characters`, which is `warn`. Within one `[lint]` or one override the code's own key wins over `default`, and an override that sets only `default` beats a key in the base `[lint.markdown]`. `default` works for the families core owns and sets nothing in a plugin's table.

There is one code for each of markdownlint's 53 rules, and [one rule of okfit's own](#markdownno-invisible-characters). A
markdownlint code is named by the rule's first name in words: MD013 is
`markdown/line-length` and its key is `line_length`; MD025 is `markdown/single-title`. The rules run over every Markdown
file of the bundle (concepts, indexes, logs and the rest), and only those that are not `off` there. A finding's message is
markdownlint's text, then the rule's other names in brackets, `MD013` among them. markdownlint's comments
(`<!-- markdownlint-disable-next-line MD013 -->`) are honored, but no comment turns on a rule that is `off`. okfit reads
no markdownlint config file.

### `markdown/no-invisible-characters`

okfit's own rule (key `no_invisible_characters`, default `warn`) reports a character a reader cannot see: a zero-width space, a
soft hyphen, a control character, a blank filler, a tag character, or one that changes the order the text is shown in.
Such a character breaks a link, a search or a copied command, and GitHub warns about some of them. It is a rule about
Markdown, not a security check. It reads the whole file, frontmatter, code and comments included, and gives a run of them one
finding, which names them by number (`U+200B`) and never prints one.

What real writing needs is not reported: a no-break space, one direction mark, variation selector or joiner that belongs to its
text (two or more in a row are reported), the flags of England, Scotland and Wales, and a byte order mark at the start of the
file. Private-use characters, which icon fonts draw, are never reported, however many there are.

Some writing needs what the rule does report: zero-width spaces between Thai or Khmer words, direction isolates around
right-to-left text, blank Braille cells, and some characters of Mongolian, old Hangul and hieroglyphs. Switch the rule off for
those files with an override. markdownlint's comments do not reach this rule, since markdownlint has no such rule; okfit's
`<!-- okfit-disable-file markdown/no-invisible-characters -->` does.

### `hard_wrapped_paragraph`

okfit's own rule (code `hard-wrapped-paragraph`, default `off`, a profile may set it) reports a paragraph whose source is broken over several lines where its reader sees no break. The paragraph of a list item, a block quote or a footnote counts too. Each paragraph gets one finding, which says how many line breaks it has. The key stands in `[lint]`, not in `[lint.markdown]`, since markdownlint has no such rule and `default` of that table must not turn it on.

It judges every Markdown file of the bundle, and those of [`[markdown] files`](#markdown-files-and-exclude), except `.mdx` files. A break the reader is meant to see is not reported: a hard line break, a line after `<br>`, the first line of a callout such as `> [!NOTE]`, a line that is another tool's syntax (`:::`, `!!! note`, `??? note`, `=== "Tab"`, `{: .class}`, `{% tag %}`, `: Definition`, `*[HTML]: ...`), and a paragraph with a line that is only `$$`. Tables, code and frontmatter are no paragraphs.

`okfit lint --fix` joins the lines with one space. The finding has no fix [where something is known to tell the lines apart](../decisions/fixes-on-diagnostics.md): another renderer, a comment to a linter, or a script without spaces between words. It changes the body, so a verified concept reads as changed until a human verifies it again. Turn the rule on for one directory with an [override](#overridesid) before you turn it on for a bundle that has verified pages.

### `cited_concept_missing`

okfit's own rule (code `cited-concept-missing`, default `off`, a profile may set it) reports a concept that cites another by its id in a code span when the bundle has no such file. `broken_links` sees only links, so a citation without one is checked by nothing else. Each span gets one finding, on the span, which names the id and the file it would have. There is no fix.

A span counts only when all of it is an id: two or more names with `/` between them, with or without `.md`, whose first name is a top-level directory of the bundle that holds concepts. A name on its own is never judged, and neither is a glob, a placeholder, a relative path, a name with another dot in it, a path with a `#heading`, or an `index` or a `log`. A file that is no concept counts as a file, and so does a directory of that path. The text of a link is left to `broken_links`. Only concepts are judged, so a log may name a concept that is gone.

It is a lint of core and not a check of a plugin, because what an id is and which file it names comes from OKF and holds under every profile. Put a [suppression comment](../decisions/suppressions.md) before an example id that is meant to have no file.

### markdownlint's defaults and an OKF bundle

`default` turns on every rule as markdownlint has it, and `single-title` then reports a concept with both a `title` and a
depth-one heading, and an index with several sections. Set `[markdown.rules.single-title] front_matter_title = ""` for the
first, and an override with `kinds = ["index"]` and `lint.markdown.single_title = "off"` for the second.

The seven `shape_*` codes report a body that departs from the shape its type declares
([above](#typesnameshape)); a profile may default each, and a type with no shape draws none.
`shape_section_missing` (default `warn`): a required section has no heading at depth 2; the message says at which other depth
one was found, if any. `shape_section_order` (`info`): a section sits out of the order `order` gives.
`shape_section_content` (`warn`): a section is empty, or lacks a kind of block or the number of links its shape asks.
`shape_section_unexpected` (`info`): a section the shape does not declare, under `extra_sections = "forbid"`.
`shape_section_duplicate` (`warn`): a second heading of a declared section. `shape_lead_missing` (`warn`): no text under the
title where `lead = "required"`. `shape_section_words` (`warn`): a section holds fewer words than its `min_words`.
A missing section or lead is reported at the title's heading and the others at the heading they are about. Drafts are
checked like any other concept.

`suppression_unused` and `suppression_invalid` (both default `warn`, never a profile's to default) are about
[okfit's suppression comments](../decisions/suppressions.md). The first reports a code a comment names that suppressed
nothing; the second a comment that names no code, a code that does not exist, or a code no comment can cover, and a comment
whose name starts like one of okfit's and is none of them. No comment suppresses either: set the key, in `[lint]` or in an
override.

`status_missing` defaults `off`, because the spec reads an absent `status`
as `stable` and core keeps no opinion about it -- the software-project
profile is the layer that raises it to `warn` (issue #110). That profile's
only other core severities are the six `shape_*` keys it sets to `off`
([above](#typesnameshape)). `source_resource_missing` (issue #106) is the
one lint core cannot run itself: a `resource` or `sources[].resource` path
that resolves to nothing in the bundle is a descriptor to core (D-24), so
`@okfit/engine` resolves it on disk in D-23 order and reports the miss.
`resource_outside_project` is okfit's repository check, not OKF's: a
`resource` value that resolves outside the project root, directly or through
a symbolic link, is reported without okfit reading, statting or passing the target to git (it
may resolve a link's real path to decide containment); see [Repository resources are classified by where they
resolve](../decisions/repository-resources.md).
`resource_ignored` and `resource_untracked` (issue #279) cover the same literal
values when the file exists locally but other checkouts would not have it: the
first for a gitignored file, the second for a file git does not track yet (not
raised once it is staged). Both are git-backed, skip a bundle outside a git
repository, and are skipped by `--skip-provenance` and the language server; see
[A cited file that other checkouts cannot see is a lint, split by whether it is
ignored](../decisions/untracked-resources.md).
`broken_links` also checks a `#fragment` against the target concept's
heading slugs (issue #69), which follow `github-slugger` ([Heading anchors
match github-slugger](../decisions/heading-slugs.md)).
`generated_at_drift` moved from `info` to `warn` when it gained a
content-comparison tier — see [Every okfit digest lives in one integrity
family](../decisions/integrity-family.md).
`verified_before_change` (core) fires when a concept has `verified` entries
but the ones at or after `generated.at` give a lower trust tier than all of
them would (OKF v0.3 §5.3, "verified before the last change"); draft,
deprecated and unknown-status concepts are exempt. `verified_drift` does not
repeat it. `verified_drift` fires when a human `verified` entry no longer covers the
concept's content: no binding (`unbound`), changed content, or a later
unbound entry. Draft and deprecated concepts are exempt (`okfit verify`
refuses them), though their signal still reads drifted. Raise it to `error` to gate on
it, or set `off` to skip the hashing. This repository's own `.config/okfit.toml` leaves it at `warn` — see [Verification drift is a
signal to weigh, never a gate](../decisions/drift-is-a-signal.md).
`generated_missing` (issue #73) fires only when `actors.agent` is set: a
concept with no `generated` block would otherwise only surface as a skip in
`okfit sync`'s post-commit report, after the commit already landed. A
`generated` written as null, `""` or `[]` counts as no block. `okfit sync` creates one only
for an unwritten key or an untagged plain null. A `generated` it skips (`""`, `[]`, a
tagged or anchored null, `{}`, or no readable `by`) and a legacy `timestamp` alone
draw a message that says to set `generated.by` by hand.
The nine bundle-set codes ([named references](../decisions/named-references.md), [which config governs](../decisions/config-authority.md), [the local file](../decisions/local-config-file.md)) are `reference_not_mounted` (the repository a name stands for is not present here, so the target is not checked; default `info`), `reference_missing` (the root is present and the target is not, or the root's own `path` names no directory in a repository that is present; `warn`), `reference_undeclared` (a `name:path` whose name no `[references]` table declares, in a bundle that declares at least one reference, or as a Publication's render source in any bundle; `warn`), `reference_local_only` (a committed bundle references a bundle only the local file declares; `info`), `config_misplaced_key` (a key in the wrong file, ignored; `warn`), `config_local_tracked` (git tracks the local file; `warn`), `private_concept_named` (a `CLAUDE.md`, `AGENTS.md` or `README.md` outside every bundle and checkout names a concept of a [private bundle](#private-bundles); `warn`), `checkout_unsettled` (a checkout okfit submits from has [work left over](cli-commands.md#work-a-checkout-has-left-over); `warn`) and `bundle_config_invalid` (a mounted bundle's own `okfit.toml` or a checkout's root config does not decode, or a checkout's bundle or config is a link that leaves the checkout; `error`).
`surface_unmatched` is the one docs-surface lint core names; it runs in `@okfit/engine`. The two publication lints are codes of okfit's own plugin, `okfit/publication-drift` (default `warn`) and `okfit/publication-orphan` (default `error`), set with `publication_drift` and `publication_orphan` in `[lint.okfit]` (so are `project_missing`, `project_multiple` and `project_not_at_root`, default `error`); with a profile of another plugin, or none, those checks do not run. A render source written `<name>:<path>` is the reference lints' to report, never `publication-orphan`. When it is a concept of a loaded bundle, `publication-drift` judges it as it does a source of the bundle's own. So in a bundle that declares no references such a source is a `reference-undeclared` warning set by `reference_undeclared`, where it was a `publication-orphan` error, and `okfit validate` can exit `0` where it failed before; set `reference_undeclared = "error"` in `[lint]` to keep the failure. The old top-level `[lint] publication_drift` and `publication_orphan` keys are gone with no alias: a config that still sets one draws `config-unknown-key` with the hint `it is now publication_drift in [lint.okfit]`. The schema label stays `1.0`.

### style-avoid, style-sentence-length and style-paragraph-length

These three codes judge the prose of a concept by the rules of the [style its bundle selects](#bundle-style). All three default to `off`, and a profile may set them. The selected style turns on each code that one of its rules can report. With no style selected they report nothing, whatever `[lint]` says.

| Code | `[lint]` key | Reports |
| --- | --- | --- |
| `style-avoid` | `style_avoid` | A spelling or a pattern that a rule reports |
| `style-sentence-length` | `style_sentence_length` | A sentence with more words than the rule allows |
| `style-paragraph-length` | `style_paragraph_length` | A paragraph with more sentences than the rule allows |

Each message ends with the id of the rule: `"in order to": write "to" (okfit/to)`. `okfit style okfit/to` prints that rule.

**Levels.** A style sets a code to the highest level of the rules that report under it, and each finding then has the level of its own rule. So under `plain` the text `, since` is `info` and the text `in order to` is `warn`, both as `style-avoid`. A level in the project's `[lint]` or in an override that differs from the style's holds for every finding of the code. `style_avoid = "info"` therefore lowers the warnings, and `"error"` raises everything. A level that the style itself gives the code changes nothing. For the level of one rule, change the rule in a style of your own.

What is read:

- Paragraphs, list items and, for `style-avoid`, headings. Tables, blockquotes, footnote definitions, images, code blocks and files that are no concept are not judged.
- `style-avoid` finds a spelling as whole words in any letter case, unless the rule asks for exact case. It finds one over markup and line endings, but never in a code span or a path.
- `style-sentence-length` counts a code span, a path and a hyphenated compound as one word each. A sentence does not end at an abbreviation (`e.g.`, `Dr.`), an initial, a version, a decimal or a file name.
- A text in parentheses that stands at the start of a sentence or after a space counts as one word of that sentence. It is measured on its own, and its finding starts with `Aside has`.
- `style-paragraph-length` measures plain paragraphs only, and no list item.

None of the three has a fix.

### plugin-style-invalid

`plugin_style_invalid` (default `warn`, never a profile's to default) reports a mistake in the writing rules or styles of a plugin that did load. It is one line on the config that declares the plugin, at the level that the bundle's own config gives. These are the mistakes:

- a rule, a group or a style that is named and does not exist;
- styles that extend each other in a circle, or a style that extends itself;
- two rules of one style that contradict each other: one reports a word that the other prefers;
- a `style_graph` function that throws, returns no directed graph, or changes what is not the plugin's own.

A style that the mistake reaches checks nothing, and `okfit style` says that it cannot be used. A name of a declared plugin that did not load is not reported here, because that plugin has a finding of its own.

### `secret-detected` and the Betterleaks config

`secret_detected` (default `error`, never a profile's to default) reports a secret [Betterleaks](https://github.com/betterleaks/betterleaks) finds in
any Markdown file of the bundle, frontmatter and code included. The finding names Betterleaks's rule and the place, never the
value. A file the scan could not finish, larger than 8 MiB or with too many findings, gets one finding that says so. okfit has [no rules of its own](../decisions/secrets-through-betterleaks.md):

- The rules are `.config/betterleaks.toml`, else `betterleaks.toml`, at the project root, else the scanner's built-in ones. A
  config that should keep the built-in rules says so with `[extend] useDefault = true`. `[extend] path` is relative to the
  project root and can name any file the user can read, but not one that extends another: that config is refused.
- The built-in rules pass over whole files by their path, such as `vendor/github.com/`. okfit scans those too, since a bundle's author
  picks its file names, unless the config, or the file it extends, has a `prefilter`: then the scanner's path filters hold,
  the built-in ones among them, and a file they pass over is not reported.
- To accept a finding, use a `betterleaks:allow` or `gitleaks:allow` marker on its line or an allowlist in that config. An `okfit-disable` comment
  cannot cover it. `secret_detected` can also be set per file in `[overrides]`.
- A bundle in the project's own repository (`[bundles.<name>]` with no checkout) uses the project's rules, its own `okfit.toml` sets
  the level, and its allow markers are obeyed.
- A bundle from another repository is scanned by the project's rules whatever its own files say, at the project's level, and the project's `[lint]`
  and `[overrides]` reach into it for this code. When its checkout is `trusted`, its own `.config/betterleaks.toml` or
  `betterleaks.toml` scans it as well, and it can raise the level.
- Betterleaks 2 refuses a gitleaks config that uses tables it dropped, such as `[[allowlists]]`. okfit then reports the config as
  rejected and the bundle as not checked, never as clean.

Where the scanner cannot run ([macOS](../limitations/secrets-on-macos.md)) or its config is refused, `lint`, `validate` and `context`
[say so](cli-commands.md#secrets-that-were-not-checked).

## Unknown keys go to extensions

An unrecognized top-level TOML key decodes into `extensions` and produces
lint `config-unknown-key` at its default severity `warn`, never an error —
config only ever tightens the spec (`packages/core/CLAUDE.md:32`).
A stray scalar under `[lint]` (`brokn_links = "off"`) is dropped, as it always
was, and reported as `lint.brokn_links`, after the top-level keys, from
whichever config file holds it (the project file, the local overlay or a mounted
checkout's own file): the config decode names it in `OkfitConfig.unknownPaths`, a
record keyed by dotted path that the merge unions across files and that is never
written back to a file or published in the JSON Schema. A key that is no plain
word is quoted in its path (`lint."a.b"`). A misspelt key of a
[shape table](#typesnameshape), of `[markdown]` or of an override is reported the same way.

`config-unknown-key` also reports, in `[lint]` and in each override's `lint`, what is well formed and sets nothing: a `[lint.<plugin>]` table that is neither `[lint.markdown]` nor one of a plugin the bundle has, a key of a plugin's table that none of its codes spells (`default` among them), and a key of `[lint.markdown]` that no rule's name could be spelt as. A well-formed key there that names no rule is not reported: a module of the project's own rules may have it.

`config-unknown-key` also names the new form of a key okfit no longer reads, and the config keeps loading:

| Old form | What to write |
| --- | --- |
| `[bundle.profile]` with `path` or `package` | Export the plugin from a module, declare it in `[plugins.<name>]`, and write `[bundle] profile = "<name>/<profile>"`. The table is not read, and neither is an `okfit-profile.toml` |
| `[profiles] allow_code = true` | Nothing: a plugin runs because the config declares it |
| `[profiles] allow_code = false` | `load_plugins = false` at the top of the config. The old key still keeps every plugin off |
| `[lint.software-project]` | `[lint.okfit]` |
| `[lint] publication_drift`, `publication_orphan` | The same keys in `[lint.okfit]` |

While a plugin of the bundle is not loaded, okfit does not report a type, a tag, a style or a `[lint.<plugin>]` table that the plugin may define.

A config with no bundle of its own (one that only mounts bundles) is checked too: its unknown keys are findings of the
bundle set, on the file that holds each, the project file or the local one.

A top-level `markdown` or `overrides` of the wrong shape (`markdown = "x"`) is a table okfit reads that does not decode, so
the config is malformed; it is not an unknown key.

## Published JSON Schema

okfit hosts a SchemaStore-compatible Draft-07 document at `schemas/1.0/config.json`, generated from `okfitConfigDocumentFields` (`@okfit/core`) by `packages/core/lib/configs/schemastore.config.ts` via `@effected/schemastore` and `effected schema` (`pnpm schema:build` / `pnpm schema:check`, the latter the CI drift gate). Its `$id` is `https://raw.githubusercontent.com/spencerbeggs/okfit/main/schemas/1.0/config.json` — the same identity `okfitConfigSchemaHost` (`@okfit/core`, beside the struct) derives, so the `#:schema` directive `okfit init` writes (`SCHEMA_DIRECTIVE`, also core's) and the document this build generates can never disagree. The version label itself is `CONFIG_SCHEMA_VERSION` in `@okfit/core`; `okfitConfigSchemaHost` derives its `versions` from it, `okfit context --format json` reports it as `config_schema_version`, and `okfit --version` prints it as `config-schema <label>` ([The engine version, not the producer version, is what a report is compared on](../decisions/comparable-version.md)). Versions are `major.minor` — an additive optional key is a minor bump, a removed or retyped key a major one. The build's drift rules are `drift: { annotations: { removed: "refuse" } }` (`schemastore.config.ts`): an added or changed annotation (title, description) is written in place, a lost one is refused, and a change to the contract (a keyword, `examples` included) is refused until `CONFIG_SCHEMA_VERSION` moves to a new label (`1.1`), which then appends beside `1.0` instead of editing it. A refused change writes nothing and `effected schema build` exits 1 with a `DRIFT` line naming each keyword that changed (`removed description (annotation) at /properties/…`); the report lines end `[rules …]`. `pnpm build` runs `schema:build` as a dependency of core's build with its logs always shown (`outputLogs: "full"` in the root and in `packages/core/turbo.json`, whose own entry overrides the root's), so a refusal fails the build and a write is never silent. SchemaStore would catalogue it under the name `config`, matching `okfit.toml`, `.okfit.toml` and `**/.config/okfit.toml`; user- and system-level files are not catalogued and should carry a `#:schema` directive instead. Unknown top-level keys are permitted by the document, matching the runtime's D-31 tolerance; every declared table is closed — `@effected/schemastore` closes generated objects by default, so no `jsonSchema.onExcessProperty` override is needed. `[lint]` is closed by a different route, because it also takes one `[lint.<plugin>]` sub-table per plugin: it is a `StructWithAdditional`, so core's keys are `properties` and every other key is a table, written as `additionalProperties` holding the namespace table's schema. An editor flags a misspelt core key (`brokn_links = "off"`, a string where a table is wanted) and accepts `[lint.recipes]`. Both `lint` tables, the root's and an override's, are published in full.

A profile of a plugin holds the same `lint` table, with one limit the project's own config does not have: it may set a default only for the codes about a bundle's content (links, indexes, footnotes, supersession, required keys, types and values, status, surfaces, document shapes) and for the codes of its own plugin. A core code that guards trust, provenance, confinement or the config (`verified-drift`, `stale`, `symlink-escape`, `config-local-tracked` and the rest) is not the profile's to default, and a plugin with a profile that sets one is refused with the code named. Core classifies every `[lint]` key in `PROFILE_MAY_DEFAULT` (`LintTable.ts`); a new core code fails a test until it is classified. A required key (`concepts.required`, a type's `required`), a required tag, a `[lint]` namespace or key and `bundle.profile` may not hold a control, bidi, zero-width or other invisible character. A type name, a tag name, a field key and an allowed value may (a mounted bundle's config can declare one), and every front end cleans a name it shows.
