# @okfit/core

## 0.28.1

### Bug Fixes

- The JSON Schema document of the config file names its address in `okfit-dev/okfit`, where the repository is now, and `okfit init` writes that address in the `#:schema` line of a new config. To move a config you already have, change `spencerbeggs/okfit` to `okfit-dev/okfit` in that line. [#857][#857]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#857]: https://github.com/okfit-dev/okfit/pull/857

## 0.28.0

### Features

- `Style.avoid` also reads the `title` and `description` of a concept's frontmatter. `DocumentProse` has them as `fields`, each a `ProseField` with its own `sourceRange`. A finding points at the word, or at the whole value when the value is folded or escaped. [#854][#854]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#854]: https://github.com/okfit-dev/okfit/pull/854

## 0.27.0

### Features

- `[checkouts.<name>] sparse` lists the files and directories of a mounted repository to check out, and everything else in it stays out of the working tree. An entry is a plain path, not a pattern. [#848][#848]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#848]: https://github.com/okfit-dev/okfit/pull/848

## 0.26.0

### Breaking Changes

#### A `[styles]` table in a config no longer works

- A plugin now holds the writing rules, and a config only selects a style with `[bundle] style`. okfit does not read `[styles]`, and reports it as `config-unknown-key` with what to do instead.

- **Migration:** a config that only had `style = "plain"` needs no change. If yours changed the style, move the change to a plugin file such as `tools/house.ts`:

```ts
import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "house",
  styles: {
    docs: {
      extends: "okfit/plain",
      rules: {
        "okfit/simply": false,
        "okfit/sentence-length": {
          guidance: "Keep a sentence to at most 30 words.",
          check: { max_words: 30 },
        },
      },
    },
  },
});
```

- Then remove `[styles]`, declare the plugin and select its style:

```toml
[plugins.house]
path = "tools/house.ts"

[bundle]
style = "house/docs"
```

#### `styles` of a plugin has a new form

- A style is a list of rules by name, with `description`, `extends` and `rules`. The tables `rules.sentence-length` and `rules.avoid` are gone, and a plugin that has them does not load.

- **Migration:** write each phrase as a rule in `style_rules` with a check of the kind `word`, and the limit as a rule with a check of the kind `sentence-length`. Then list the rules in the style.

#### The exports for styles changed

- `StyleDeclaration`, `StylePhrase`, `StyleConfig`, `Style.guidance`, `OkfitConfig.styles` and `KnownPlugin.styles` are gone.

- `Style.resolve` takes a `StyleBook` and the `[bundle]` table, and `ResolvedStyle` is a list of rules.

- `Style.avoid` and `Style.sentenceLength` take the whole `ResolvedStyle` in place of one rule of it.

- `Style.unknown` takes the `StyleBook` first, then the `[bundle]` table and the plugins.

- `StyleFinding` has `rule`, `message`, `level` and `range`, and the message ends with the id of the rule.

- `unknownConfigKeys` takes the styles as its third argument.

- `ProseSentence` has `asides`, and `words` counts each text in parentheses as one word.

- **Migration:** make a book with `StyleBook.of(plugins)`, and pass it to `Style.resolve(book, config.bundle)` and `Style.unknown(book, config.bundle, plugins)`. Pass the style that `Style.resolve` returns to `Style.avoid` and `Style.sentenceLength`. Read what a style asks for from the `guidance` of its rules.

### Features

#### Style rules in plugins

- A plugin can export `style_groups`, `style_rules`, `styles` and `style_graph`.

- A rule can report a word, a regular expression, a long sentence or a long paragraph, or only give advice. It holds its guidance, its reason and its examples.

- A style can extend one of another plugin, add and remove rules, and change a rule for itself.

- `related` and `contrasts` connect rules, and `style_graph` can do it with code.

- A preferred word, a pattern's `say` and a spelling to report have at most 200 characters, because a finding would cut a longer one. A plugin with a longer one does not load.

#### New lint codes

- `style-paragraph-length` reports a paragraph with too many sentences. It is `off` until the selected style has such a rule.
- `plugin-style-invalid` (`warn`) reports rules or styles that do not fit together, such as a style that names a rule which does not exist. [#844][#844]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#844]: https://github.com/okfit-dev/okfit/pull/844

## 0.25.0

### Breaking Changes

#### `Plugin` replaces `Profile`

- `Profile`, `ProfileHeader`, `ProfileManifest`, `ProfileCode` and the `ProfileApi`, `ProfileContract`, `ProfileModule`, `ProfileRegister`, `ManifestProblem`, `ProfileCodeDefaults`, `NamespacedName` and `LintProfile` types are gone.

- **Migration:** read a plugin with `Plugin.decode`, and use `PluginDefinition`, `PluginApi`, `PluginContract`, `PluginProblem`, `CodeDefaults`, `NamespacedCode` and `KnownPlugin`. To write a plugin, use `@okfit/sdk`.

#### The config schema has `[plugins.<name>]` and `load_plugins`

- `bundle.profile` is a string only, and `[profiles]` is gone. In your config, declare the plugin in `[plugins.<name>]`, write `profile = "<plugin>/<profile>"`, and use `load_plugins = false` in place of `allow_code = false`. The `registry` of a plugin is an `http` or `https` URL with no user name, password, query or fragment. An old config still decodes, and `config-unknown-key` says what to write for each old form.

### Features

- New lint codes `plugin-unloadable`, `plugin-contract-unsupported`, `plugin-not-loaded` and `plugin-definition-clash`. The `profile-*` codes about loading are gone, so remove them from `[lint]`. [#835][#835]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#835]: https://github.com/okfit-dev/okfit/pull/835

## 0.24.0

### Features

- The lint code `resource-changed` (default `info`), set with `resource_changed` in `[lint]`: a file a concept cites changed since a human verified the concept.
- The lint code `checkout-unsettled` (default `warn`), set with `checkout_unsettled`: a checkout okfit submits from has work left over. [#828][#828]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#828]: https://github.com/okfit-dev/okfit/pull/828

## 0.23.0

### Features

- `MARKDOWN_RULES` lists every Markdown rule with its code, its `[lint.markdown]` key, markdownlint's name for it and what it asks. `unknownMarkdownRules` finds the names in a config that are no rule. [#827][#827]

### Documentation

- The config schema's text for a checkout's `bundles` says that a code repository's own bundle is taken too. [#818][#818]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#818]: https://github.com/okfit-dev/okfit/pull/818

[#827]: https://github.com/okfit-dev/okfit/pull/827

## 0.22.0

### Breaking Changes

- `DiagnosticCode` has a new member, `markdown/<alias>`, the codes of a family core owns, and `Profile.reportSource` and a check's `source` can be `markdown`. An exhaustive match over either needs a case for it.
- `CheckStatus` no longer has the string `"unavailable"`. A check that cannot run now says why: `{ unavailable: "<reason>" }`, and `Check.make` refuses a reason with no visible text. Migrate by replacing `status: "unavailable"` with `status: { unavailable: "why it cannot run" }`.
- `CheckStatus` has a new value, `disabled-by-front-end`, for a check that a front end switched off. Only a front end's switch gives it, so `Check.make` refuses a check that declares it. An exhaustive match over `CheckStatus` needs a case for it.
- `LintCode` has a new member, `override-unmatched`, so an exhaustive match over it needs a case.
- A top-level `[markdown]` or `[overrides]` in a config is a table okfit reads, where it was an unknown key that drew a warning. An existing one of the wrong shape (`markdown = "x"`) now fails the load of the config: correct it or rename it.
- A `markdown/<alias>` code that nothing sets resolves to `off`, where it was `error`.
- `ConfinementError` gains the reason `not-regular`. `readConfinedBytes`, `readConfinedPrefix` and `readConfinedString` fail with it for a FIFO, a socket or a device, which they no longer open.

### Features

- `[bundle] access = "read"` in a config decodes and is in the JSON schema. `read` is the only value; any other fails the load. [#790][#790]
- `secret-detected` (`secret_detected` in `[lint]`, `error` by default) is the code for a secret in a bundle's file. An `okfit-disable` comment cannot cover it.
- A check can declare `requires: ["secrets"]` and ask the new `SecretFacts` service for the secrets in a text. [#782][#782]
- `cited_concept_missing` in `[lint]` (code `cited-concept-missing`, default `off`) reports a concept that cites another by its id in a code span, such as `decisions/some-name`, when the bundle has no such file. Only a span that is exactly an id below a top-level directory of concepts counts. [#807][#807]
- `IntegrityVerified` reads `resources`, an optional map from each file a concept cites to a digest of that file at the time a human verified the concept. An unreadable entry is reported as `value-malformed` and dropped alone, so it never voids the verification. No okfit command writes or checks the map yet. `ResourceDigests` is its schema. [#789][#789]
- `CORE_CODE_NAMESPACES` lists the code families core owns, each with the report source its findings carry. Today it holds `markdown`.
- `MarkdownCode` is the schema of a `markdown/<alias>` code.
- `coreNamespaceOf(code)` gives the core-owned family a code belongs to, or `undefined`.
- `CodeSource` is the type of a code's report source. `Profile.reportSource` now looks the source up where the code is defined. [#766][#766]
- `Scaffold.pending(definition, { actor? })` lists the required keys a new concept lacks when only the required options are given. It uses the rule behind the `pending` of `Scaffold.render` and renders nothing. [#811][#811]
- `[types.<Name>.shape]` declares the sections a concept of the type holds, their order and what each must contain; `shape = false` turns it off at that layer
- Six lint codes report a body that departs from its shape: `shape-section-missing`, `shape-section-order`, `shape-section-content`, `shape-section-unexpected`, `shape-section-duplicate` and `shape-lead-missing`. `shape-section-words` is declared and planned: nothing raises it yet
- `Shape` exports the schema and the pure `resolve`, `compare`, `message`, `insertion` and `fix`
- A misspelt key of a shape table is reported as `config-unknown-key`
- `Facts.ReferencedConcepts` holds each `name:path` reference of a bundle that is a concept of a loaded bundle, as `{ bundle, id, body }`, where `body` is the digest of the concept's body. `ReferencedConcept` and `ReferencedConcepts` are its types.
- A profile's code module can read it as `api.Facts.ReferencedConcepts`. The contract stays at version 1. [#811][#811]
- `[overrides.<id>]` sets severities for some of the files. `files` (globs, relative to the project root of the config) and `kinds` (`concept`, `index`, `log`, `bundle-file`) say which, and `lint` holds the severities. It beats `[lint]` for those files, and overrides apply in the order of their ids. A severity an existing config sets does not change. An empty glob, or a `!` alone, is refused.
- `[lint.markdown] default` sets every code of the `markdown` family that has no key of its own.
- `[markdown.rules.<id>]`, also inside an override, holds the settings of one markdown rule.
- A profile manifest may carry `[overrides]` and `[markdown.rules]`. Its overrides may set only the codes its `[lint]` may, and each must have `files` or `kinds`. A profile's override beats a general `[lint]` key of the project, and the project changes it by writing the same override id.
- `override-unmatched` (`[lint] override_unmatched`, default `warn`) reports a glob in an override's `files` that matches no file of the bundle, and an override with neither `files` nor `kinds`. An override whose `files` are the profile's is not judged.
- `OkfitConfig.scopedSeverityFor` gives a code's base severity and the overrides that set it, and `OkfitConfig.severityFor` takes the file as an optional last argument. `severityAt`, `severitiesOf` and `selectsFile` read the scoped value.
- `unknownFamilyKeys` lists the lint keys of a config that set nothing, those in its overrides included, and `unknownConfigKeys` gives the messages for every unknown key of a config. [#766][#766]
- `Diagnostic.fix` is an optional `DiagnosticFix`: a title, Markdown edits, whether it is safe, and a group. The markdown rules attach the edit they know, as a suggestion where it could change what the document says or its code holds, and `shape-section-missing` attaches the insert of the section as a suggestion.
- `ProfileApi` gains `DiagnosticFix`, so a profile's check can offer a fix.
- `DiagnosticFix.fits`, `ordered` and `applyAll` say whether a fix fits a text and apply its edits.
- `MarkdownFixes` puts the fixes of the markdown rules together. [#785][#785]
- `hard_wrapped_paragraph` in `[lint]` (code `hard-wrapped-paragraph`, default `off`) reports a paragraph broken over several source lines where its reader sees no break. Its safe fix joins the lines. A paragraph gets none where GitHub, markdown-it, a linter's comment or a script without spaces between words is known to tell the lines apart. [#790][#790]
- `markdown/no-invisible-characters` is the first rule okfit adds to the `markdown` family. It reports zero-width spaces, control characters, characters that change the order text is shown in and other characters a reader cannot see. It is `warn` where nothing sets it. [#781][#781]
- `CoreChecks.markdown` runs markdownlint's rules over one Markdown file, one `markdown/<alias>` code per rule, each under its settings from `[markdown.rules.<rule>]`. [#778][#778]
- `Facts.Markdown` names the text and the parse of any Markdown file of a bundle, concept or not, for a document-scope check. Its value is a `MarkdownFile`. It is not among the facts a profile's code may read [#766][#766]
- `[markdown.custom_rules.<id>]` names a module of the project's own markdown rules and the files they judge. A finding is `markdown/<alias>`, with levels, overrides and suppression comments as for a built-in rule.
- `readCustomMarkdownRules` reads the rules a module exports, and `customMarkdownCheck` makes the check that runs them.
- `markdown_rules_skipped` (default `info`) says that such a module was not allowed to run, and `markdown_rules_unloadable` (default `error`) that it did not load. [#806][#806]
- `path-hidden-character` (`[lint] path_hidden_character`, default `warn`) reports a file or directory name that holds a character a reader cannot see, such as a zero-width space or a direction override. It shows the character as `<U+200B>` and reports a directory once; a directory with no file in it is not seen.
- `hiddenPathMessages` gives what the check says of one path.
- `LintCode` has a new member, `path-hidden-character`, so an exhaustive match over it needs a case.
- `Facts.MarkdownSettings` names the settings of each markdown rule for one file: `[markdown.rules.<rule>]` with the matching overrides merged over it. It is not among the facts a profile's code may read
- `OkfitConfig.scopedMarkdownSettings` and `markdownSettingsAt` resolve those settings from a config [#774][#774]
- `[bundles.<name>]` and `[checkouts.<name>]` take `private = true`, which says that a public file of the project must not name the concepts of that bundle, or of any bundle in that checkout. `private-concept-named` is a new lint code, `warn` by default, set in `[lint]` as `private_concept_named`. [#785][#785]
- `frontmatter-missing`, `type-missing` and `non-concept-unlisted` have a `range`: the start of the file, or its frontmatter, or a `type` that is not text. The text and JSON reports of `okfit validate` show the line, and an editor marks the place. [#806][#806]
- `[markdown] files` and `exclude` in the config name Markdown files outside every bundle, relative to the project root.
- `file` is a new kind for `[overrides.<id>] kinds`: a Markdown file outside every bundle.
- A document check may declare `documents: "all"` when it is true of any Markdown file.
- An `okfit-disable` comment that names an unknown code is reported as naming "no lint code here", since the comment may stand in a file outside every bundle. [#789][#789]
- A type with no scaffold body of its own takes one from its shape: `Scaffold.of` writes the title, then the heading of each section the shape requires, in order. A declared `body` still wins, and a type with no shape keeps the title alone. [#785][#785]
- `notRegularFile` gives the one wording for a path that is not a regular file.
- `Suppressions` reads the `okfit-disable` comments of a document and says which findings they cover. `Facts.Suppressions` holds the comments of one file.
- `[lint]` takes `suppression_unused` and `suppression_invalid`, both `warn` by default. [#780][#780]
- `[styles.<name>]` declares a writing style as data: the most words a sentence may hold (`rules.sentence-length`) and phrases to avoid with what to write in place of each (`rules.avoid`). `[bundle] style` selects one. A profile's manifest can declare styles and cannot select one. Core declares none.
- `style-sentence-length` and `style-avoid` report a sentence over the limit and an avoided phrase in a concept, each at its exact range. Both are `off` by default, so a bundle that selects no style reports nothing new.
- A misspelt key of a style, and a `[bundle] style` that names no declared style, is `config-unknown-key`.
- `shape-section-words` is now reported, for a section of a concept that has fewer words than the `min_words` its type's shape sets. Until now the key was read and did nothing.
- `Prose` reads a concept as sentences with a name, their words and their range. `Style` resolves a style, renders its guidance and finds what breaks it. `Facts.Prose` and `Facts.Style` are the facts behind the checks, and are no part of what a profile gets. [#806][#806]

### Bug Fixes

- `missing-index` shows a hidden character of the directory's name as a marker in its message. [#790][#790]
- `Bundle.load` reports a FIFO, a socket or a device at a `.md` path as `walk-unreadable`, itself or behind a link inside the bundle, and as `symlink-escape` behind a link that leaves it. Such a file used to be left out without a word. An `index.md` like that is not also reported as missing. [#789][#789]
- Front matter with misplaced YAML, such as a first line indented further than the lines after it, is reported as `frontmatter-unparseable`. The indented line was dropped without a word before, so an indented `type` was reported as missing [#790][#790]
- The config schema's description of `reference_undeclared` says that it also covers a Publication's render source. [#766][#766]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.43.0 | ^0.47.0 |
| @effected/files | peerDependency | updated | ^0.15.0 | ^0.18.0 |
| @effected/git | peerDependency | updated | ^0.49.0 | ^0.51.0 |
| @effected/glob | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/jsonc | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/kit | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/markdown | peerDependency | updated | ^0.43.0 | ^0.46.0 |
| @effected/schemastore | peerDependency | updated | ^0.38.0 | ^0.39.0 |
| @effected/source | peerDependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/toml | peerDependency | updated | ^0.24.0 | ^0.26.0 |
| @effected/walker | peerDependency | updated | ^0.38.0 | ^0.41.0 |
| @effected/yaml | peerDependency | updated | ^0.34.0 | ^0.36.0 |
| @effected/markdown-lint | peerDependency | added | — | ^0.6.0 |

[#768][#768]

### Maintenance

- The repository moved to `okfit-dev/okfit`: the `repository`, `homepage` and `bugs` links in `package.json` now point at the new home [#761][#761]

### Other

- A profile's code module receives `ProfileFacts`, a frozen object of the facts it had before and `ReferencedConcepts`. Facts added for core's own checks are not part of the profile contract [#766][#766]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#761]: https://github.com/okfit-dev/okfit/pull/761

[#766]: https://github.com/okfit-dev/okfit/pull/766

[#768]: https://github.com/okfit-dev/okfit/pull/768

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

## 0.21.0

### Breaking Changes

- `CoreChecks.supersededByUnresolved.reads` is now `{ resolved: Facts.SupersededByTarget }`, where it was `{ targets: Facts.LinkTargets }`. A runner of your own that resolves the check's reads must resolve the new key `resolved` (and no longer `targets` for this check), or registry validation refuses the check. Migrate by resolving `Facts.SupersededByTarget` for the document and passing it as `resolved`.

#### `publication-drift` and `publication-orphan` are no longer core lint codes

- `LintCode` no longer contains `publication-drift` or `publication-orphan`, and the `[lint]` table no longer has the keys `publication_drift` and `publication_orphan`. Both codes belong to the `software-project` profile now and are `software-project/publication-drift` and `software-project/publication-orphan`. There is no alias for the old names.

- **Migration:** replace a `switch` or comparison on the old codes with the namespaced ones. In a config file, move the two keys under `[lint.software-project]`; a key left under `[lint]` is ignored and reported as `config-unknown-key`.

```toml
[lint.software-project]
publication_drift = "off"
```

#### A diagnostic's `code` is open to profile codes

- `DiagnosticCode` is now a conformance code, a lint code or a profile code (`<namespace>/<name>`, `ProfileCode`). Code that matched the type exhaustively with a `switch` or a `Record<DiagnosticCode, ...>` needs a case for the profile form; `Profile.reportSource(code)` says where a code's findings are reported from (`core.conformance`, `core.lint` or `profile`). `Check.make` accepts a profile code among a check's `codes`; it used to refuse any code but a core one.

#### `bundle.profile` can be a table

- `OkfitConfig`'s `bundle.profile` is now a profile name or a table that sets exactly one of `path` and `package`. Code that read it as a string must handle the table. `OkfitConfig.lint` is now a `LintConfig`: core's keys plus one `[lint.<namespace>]` table per profile, where a profile's codes are set with each hyphen written as an underscore.

### Features

- `Graph.supersededBy(concept, targets)` resolves a deprecated concept's `superseded_by` the way the check judges it: `undefined` for a concept that is not deprecated or sets none. `targets` is a thunk, asked only when there is a value to resolve.

- `Facts.SupersededByTarget` is the document-scope fact that holds that resolution. `CoreChecks.supersededByUnresolved` reads it, so the check reruns when its own document's resolution moves and not for a heading or a file it does not name.

- A memoized check may now require `Path.Path` beside `Digest`, so a check joins paths with the `Path` service instead of importing `node:path`. `EngineFactServices` includes it. `Path` is pure and fixed for the life of the engine, so a result kept until a fact moves cannot go stale on it. `FileSystem` and an undeclared `GitFacts` or `DiskFacts` are still refused.

- `MemoizedInput` gains an optional `off`: the codes of the check that are configured `off` for the root, so a check that weighs a code at a cost can skip it. The runner reruns the check when a code's severity changes. [#687][#687]

- `DiagnosticRange.fromIndex(index, offset, length)` builds a range from a line index you already hold, so many ranges over one text share a single scan. It takes the kit's structural `SourceIndex`, so an index from another installed copy of `@effected/source` type-checks.

- `DiagnosticRange.fromDocument(document, offset, length)` builds a range through a parsed document's own line index, the call for any check that holds a `MarkdownDocument` and builds many ranges over it.

- Both answer exactly what `DiagnosticRange.fromOffset` answers over the same text, and `fromOffset` is unchanged.

#### The public profile contract

- A profile is a manifest, `okfit-profile.toml`, and an optional code module. `Profile.decodeManifest` reads the manifest strictly and returns the problems it finds, one per line; `ProfileManifest`, `ProfileHeader`, `ProfileApi`, `ProfileModule` and `ProfileRegister` describe what a profile provides and receives. A manifest names the profile and the contract major it was written for, and may declare concept types, tags, lint defaults, its own codes, its checks, docs presets and the layout `okfit init` creates. Its code module's default export is `register(api)`, which returns the profile's checks. A profile's codes and checks are namespaced by its name, so two profiles never collide, and the names a profile may not take are reserved (`Profile.isReservedNamespace`).

- The contract carries a version. `Profile.CONTRACT` gives the current and the supported majors, and an okfit that meets a profile written for a newer one refuses it as `profile-contract-unsupported`, before it reads the rest of the manifest.

#### Concept scaffolds

- A type may declare `[types.<Name>.scaffold]`: the options a new concept takes, the frontmatter, the body and the file it is written to, with `{option}` placeholders. `Scaffold` renders it, `ScaffoldDeclaration` and `ScaffoldOption` are its schemas, and a type whose scaffold cannot be built is reported as the new `scaffold-invalid` warning. A scaffold may never set `type`, `generated`, `verified` or the integrity key, and an option value placed in a file name may not hold a `/` unless the option is `kind = "path"`. A field declaration also takes `list = true` for a value that is a list or a structure, which a scaffold leaves to the author.

#### Profile code lint codes and settings

- `profile-unloadable` (error) and `profile-contract-unsupported` (error) report a profile that was refused; `profile-code-skipped` (info) reports a profile whose code did not run and says why.
- `[profiles] allow_code` and `[checkouts.<name>] trusted` are the config's two switches for the code of a profile that is not built in. Both default to `false`, and a `false` wins wherever it is written; a user-level or system config can only withhold. The keys alone run nothing, because the user must also grant the repository (see `@okfit/engine`).
- A profile may default only the core codes that are about a bundle's content (`PROFILE_MAY_DEFAULT`); a key about trust, provenance, confinement or config is refused, naming the code.
- `config-unknown-key` now also reports a key that okfit ignored under a table it knows (`[lint] brokn_links`), not only a top-level key. `OkfitConfig.lintCodeInfo` gives a lint code's default and description. [#691][#691]

#### A confined read refuses a file whose real location is outside the root (Linux)

- Every file okfit reads under a bundle is confined to the bundle root, so a symbolic link cannot lead a read outside it. `@okfit/core` already refused a link it could see. On Linux it now also asks the open file where it really is, and refuses it as `outside` when that place is not under the root. This closes a race in which a directory above the file is swapped for a link between the checks and the read.

- The same read is now used for every file `Bundle.load` reads, with the bundle's real root worked out once per load instead of once per file.

#### `readConfinedPrefix` reads at most the first bytes of a file

- `readConfinedPrefix(root, target, maxBytes, options?)` is a confined read that never holds more than `maxBytes` of the file in memory, and answers `{ bytes, size }`: the bytes read and the file's whole size. It refuses a link exactly as `readConfinedBytes` does, with the same `ConfinementError` reasons (`outside`, `unresolvable`, `changed`).

- `readConfinedBytes` and `readConfinedString` take an optional third parameter, `{ realRoot? }`. A caller that reads many files under one root passes the root's real path once and does not pay for resolving it on every read.

### Bug Fixes

- On Linux, on a case-insensitive mount, a root spelled in a different letter case than it has on disk refuses every file under it as `outside`, because the open file's real path no longer matches the root as written. Spell the root as it is on disk. Other platforms are not affected.
- Not closed: where the platform does not report an open file's real path (macOS, Windows, a container without `/proc`), a directory swapped for a link above the file during a read can still redirect that read. A file swapped for a link at the file itself is refused on every platform. [#689][#689]

### Performance

- Every range core reports for a parsed document (concept diagnostics, frontmatter diagnostics, reserved-file diagnostics and entries, and link-graph edge positions) is now built from the document's one line index instead of rescanning the text for each range. The ranges themselves are unchanged. Parsing a large `log.md` dropped from about 49 ms to about 10 ms of CPU in our measurement. [#684][#684]

### Refactoring

- `Bundle` reads the position of a frontmatter parse failure from `FrontmatterDecodeError.diagnostics`, added in `@effected/markdown` 0.42. The diagnostics and their messages are unchanged. [#684][#684]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.42.0 | ^0.43.0 |
| @effected/git | peerDependency | updated | ^0.48.0 | ^0.49.0 |
| @effected/kit | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/markdown | peerDependency | updated | ^0.41.0 | ^0.43.0 |
| @effected/schemastore | peerDependency | updated | ^0.37.0 | ^0.38.0 |
| @effected/files | peerDependency | added | — | ^0.15.0 |

[#684][#684]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#684]: https://github.com/spencerbeggs/okfit/pull/684

[#687]: https://github.com/spencerbeggs/okfit/pull/687

[#689]: https://github.com/spencerbeggs/okfit/pull/689

[#691]: https://github.com/spencerbeggs/okfit/pull/691

## 0.20.0

### Breaking Changes

- Every lint now runs as a check that the engine reruns by what it read, so core no longer exports a function that runs them all. `@okfit/engine` runs the checks, and `okfit validate`, `okfit lint`, the MCP server and the language server report the same findings as before.

- `Validate.lint` and `Validate.all` are removed. `Validate.conformance` and `ValidationReport` stay.

- `ValidateOptions` is removed.

- `LINT_CODE_ORDER` lists the lint codes in the order they report in.

- **Migration:** a caller that ran `Validate.lint` over a loaded bundle runs the engine instead (`@okfit/engine`'s `run`, or an engine built with `makeEngine`), whose report carries the same lint findings. A caller that wanted a code left out passes `disabledChecks` to the engine, or sets the code to `off` in `[lint]`.

### Features

#### The check contract

- A check is declared in `@okfit/core` as data plus an Effect: its `id`, the `codes` it may emit, its report `source`, `scope` (`document`, `bundle` or `set`), `status`, the facts it `reads`, the outside state it `requires` and a `kind`. `Check.make` builds one and throws, as a programming error, on a check with no code, a namespaced code, a memoized check that declares `refresh`, an opaque check that declares `requires`, or a bundle- or set-scope check that reads a document-scope fact.

- `memoized` checks run again only when a fact they read changed. A memoized check's `run` takes a `MemoizedInput` (root, file and the read values) with no clock, so one that reads `now` does not compile: it reads `Facts.Now`.

- `opaque` checks read what the engine cannot see and follow an optional `RefreshPolicy`: a `maxAge`, or a pure `check` over the facts it lists that answers a boolean, `Check.refresh(reason)` or `Check.reuse(reason)`. Their `run` takes an `OpaqueInput`, which adds `now`.

- `requires: ["git" | "disk"]` lets a memoized check use the engine's `GitFacts` and `DiskFacts`. `Check.make` types the check's requirements as `Digest` plus the services it declares, so a `run` that needs git without declaring it does not compile.

- The types `Check`, `CheckDeclaration`, `AnyCheck`, `MemoizedInput`, `OpaqueInput`, `CheckReads`, `CheckScope`, `CheckStatus`, `ReadValues`, `RefreshPolicy` and `RefreshAnswer` are exported.

#### Facts

- `Facts` names what a check can read: `Facts.Document` (one file's parse), `Facts.LinkTargets` and `Facts.Bundle`, then `Facts.Now` (the clock, set scope), the narrow config projections `Facts.TypeRules`, `Facts.Actors`, `Facts.ConfigFile` and `Facts.NonConcepts`, and `Facts.Layout`, `Facts.DeclaredVersion` and `Facts.Walk`. A check reads only its part of the config, so another key's change does not rerun it.

#### Outside state

- `GitFacts` and `DiskFacts` (with their shapes, `EngineFactServices`, `OutsideState` and `OutsideService`) are the services a check that declares `requires` is given. `DiskFacts` answers `exists`, `stat`, `lstat`, `realPath`, `confinedReal`, `relativeWithin` and `matches`.

#### Every lint is a check

- `CoreChecks` holds a check for each lint core reports: `broken-links`, the per-document lints, the bundle-level lints (`config-unknown-key`, `config-okf-version-stale`, both halves of `actor-email`, `missing-index`) and the load-time findings (`load-walk` and `load-document`). The conformance tier stays `Validate.conformance`.

- `isLintCode` is the one guard for a lint code.

- `loadTimeLint(bundle, severity)` answers the load-time findings, the ones the two load-time checks give, for a caller that holds a bundle.

- `Derive.layout(bundle)` builds the layout that `missing-index` reads; it is `@internal`, public only so the engine shares it.

#### A loader that can be driven in pieces

- `Bundle.load` is now the composition of four steps that are each exported: `Bundle.read` (walk the bundle and read every Markdown file, parsing nothing), `Bundle.readFile` (read one file), `Bundle.parseFile` (parse one file's text, purely) and `Bundle.assemble` (build the `LoadedBundle` from a read and the parsed files, parsing any entry that has no parse yet). A caller that holds parsed files can reparse one and assemble again instead of loading the whole bundle. The result of `Bundle.load` is unchanged. The new `BundleRead`, `BundleReadEntry` and `ParsedFile` types describe the pieces.

#### Per-document links

- `Graph.documentEdges(concept, targets)` returns the edges of one document, each with the kind of its target node, so a dangling link is `kind: "missing"`. They match the edges `Graph.fromBundle` holds for that document.
- `Graph.linkTargets(bundle)` returns what every document's links resolve against: the walked files, the concept ids, the root fallback and each concept's heading slugs.
- `Graph.resolveIn(targets, from, raw, field?)` resolves a link over those targets, with the same answer as `Graph.resolve`.
- `LinkTargets.equals(a, b)` is true when no link in any document could resolve or anchor differently, whatever else changed. A prose edit leaves two values equal. [#659][#659]

### Refactoring

- Frontmatter decoding in `Bundle` now goes through the kit's synchronous `YamlFrontmatter.decodeResult` instead of calling the YAML engine directly. The diagnostics and their messages are unchanged. [#678][#678]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.41.0 | ^0.42.0 |
| @effected/git | peerDependency | updated | ^0.46.0 | ^0.48.0 |
| @effected/glob | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/kit | peerDependency | updated | ^0.22.0 | ^0.24.0 |
| @effected/markdown | peerDependency | updated | ^0.39.0 | ^0.41.0 |
| @effected/walker | peerDependency | updated | ^0.37.0 | ^0.38.0 |

[#671][#671]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#659]: https://github.com/spencerbeggs/okfit/pull/659

[#671]: https://github.com/spencerbeggs/okfit/pull/671

[#678]: https://github.com/spencerbeggs/okfit/pull/678

## 0.19.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/git | peerDependency | updated | ^0.45.0 | ^0.46.0 |
| @effected/markdown | peerDependency | updated | ^0.38.0 | ^0.39.0 |

[#652][#652]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#652]: https://github.com/spencerbeggs/okfit/pull/652

## 0.19.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.40.0 | ^0.41.0 |
| @effected/git | peerDependency | updated | ^0.44.0 | ^0.45.0 |
| @effected/glob | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/walker | peerDependency | updated | ^0.36.0 | ^0.37.0 |

[#645][#645]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#645]: https://github.com/spencerbeggs/okfit/pull/645

## 0.19.5

### Bug Fixes

- The span around reading a config file no longer records the file's path as an attribute.

### Refactoring

- The spans around confined reads are renamed to `Module.operation`: `okfit/ConfinedRead/readConfinedBytes` is now `ConfinedRead.readConfinedBytes`, and `readConfinedString` likewise. Individual span names are not a contract and may change between releases. [#618][#618]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.39.0 | ^0.40.0 |
| @effected/git | peerDependency | updated | ^0.43.0 | ^0.44.0 |
| @effected/kit | peerDependency | updated | ^0.21.0 | ^0.22.0 |

[#638][#638]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#618]: https://github.com/spencerbeggs/okfit/pull/618

[#638]: https://github.com/spencerbeggs/okfit/pull/638

## 0.19.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/kit | peerDependency | updated | ^0.20.0 | ^0.21.0 |

[#616][#616]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#616]: https://github.com/spencerbeggs/okfit/pull/616

## 0.19.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.38.0 | ^0.39.0 |
| @effected/git | peerDependency | updated | ^0.42.0 | ^0.43.0 |
| @effected/kit | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | peerDependency | updated | ^0.37.0 | ^0.38.0 |
| @effected/yaml | peerDependency | updated | ^0.33.0 | ^0.34.0 |

[#608][#608]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#608]: https://github.com/spencerbeggs/okfit/pull/608

## 0.19.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | devDependency | updated | ^0.37.0 | ^0.38.0 |
| @effected/git | devDependency | updated | ^0.41.0 | ^0.42.0 |
| @effected/kit | devDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/plugin | devDependency | updated | ^0.8.3 | ^0.8.4 |
| @effected/schemastore | devDependency | updated | ^0.37.0 | ^0.37.1 |
| @effected/walker | devDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/workspaces | devDependency | updated | ^0.51.0 | ^0.51.1 |
| @effected/config-file | peerDependency | updated | ^0.37.0 | ^0.38.0 |
| @effected/git | peerDependency | updated | ^0.41.0 | ^0.42.0 |
| @effected/kit | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/walker | peerDependency | updated | ^0.35.0 | ^0.36.0 |

[#588][#588]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#588]: https://github.com/spencerbeggs/okfit/pull/588

## 0.19.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.36.0 | ^0.37.0 |
| @effected/git | peerDependency | updated | ^0.40.0 | ^0.41.0 |
| @effected/glob | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/jsonc | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/kit | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/markdown | peerDependency | updated | ^0.36.0 | ^0.37.0 |
| @effected/schemastore | peerDependency | updated | ^0.36.0 | ^0.37.0 |
| @effected/toml | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/walker | peerDependency | updated | ^0.34.0 | ^0.35.0 |
| @effected/yaml | peerDependency | updated | ^0.32.0 | ^0.33.0 |

[#586][#586]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#586]: https://github.com/spencerbeggs/okfit/pull/586

## 0.19.0

### Features

- The config schema gains a `[settle]` table with one key, `sign_in_background` (boolean, default `true`). It lets the background monitor make a signed commit when it repairs a pull request for `okfit bundles settle`; set it to `false` and a repair that needs a signature is left for a foreground run.
- `[settle]` is read from your merged config only (user, local and project files). A `[settle]` table inside a mounted knowledge repository's own config is ignored with a `config-misplaced-key` warning, so a knowledge repository cannot turn background signing on. [#572][#572]

```toml
[settle]
sign_in_background = false
```

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/git | peerDependency | updated | ^0.39.0 | ^0.40.0 |
| @effected/glob | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/jsonc | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/kit | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/markdown | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/schemastore | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/toml | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/walker | peerDependency | updated | ^0.33.0 | ^0.34.0 |
| @effected/yaml | peerDependency | updated | ^0.31.0 | ^0.32.0 |
| effect | peerDependency | updated | ~4.1.0 | ~4.2.0 |

[#572][#572]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#572]: https://github.com/spencerbeggs/okfit/pull/572

## 0.18.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/git | peerDependency | updated | ^0.39.0 | ^0.40.0 |
| @effected/glob | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/jsonc | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/kit | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/markdown | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/schemastore | peerDependency | updated | ^0.35.0 | ^0.36.0 |
| @effected/toml | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/walker | peerDependency | updated | ^0.33.0 | ^0.34.0 |
| @effected/yaml | peerDependency | updated | ^0.31.0 | ^0.32.0 |
| effect | peerDependency | updated | ~4.1.0 | ~4.2.0 |

## 0.18.0

### Bug Fixes

- Corrects missing peer dependency in `@okfit/core`

## 0.17.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.34.0 | ^0.35.0 |
| @effected/git | peerDependency | updated | ^0.36.0 | ^0.37.0 |
| @effected/kit | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/markdown | peerDependency | updated | ^0.34.0 | ^0.35.0 |
| @effected/toml | peerDependency | updated | ^0.21.0 | ^0.22.0 |

## 0.17.0

### Features

- Part of [#443][#443]; delivers [#452][#452], [#445][#445] and [#446][#446].

#### Config keys for a bundle set

- `okfit.toml` accepts new keys, and the config JSON Schema describes them:

- `repo`: this repository as `owner/name` or a git URL; it falls back to the origin remote.

- `[bundle] name`: the bundle's name, defaulting to its directory's base name.

- `[bundle_set] discover`: globs, relative to the project root (for a config at `.config/okfit.toml`, the directory that holds `.config`, not `.config` itself), that find the `okfit.toml` of each bundle a knowledge repository holds.

- `[bundles.<name>]` with `path` and `access`: bundles declared directly.

- `[checkouts.<name>]` with `repo`, `path`, `kind` (`submodule`, `clone` or `path`), `bundles`, `access`, `purpose`, `layout` and `start_here`: repositories present here.

- `[references.<name>]` with `repo` and an optional `path`: what a `name:path` link or resource means.

- `[contribute]` with `flow`, `branch`, `merge`, `signed` and `needs_approval`: how to contribute to a knowledge repository.

- Names are lower-case, 2 to 32 characters, and may not be a URL scheme such as `http` or `git`. `access` is `read` or `read-write`; a checkout can narrow what a repository allows and never widen it. A `references.<name>.path` must be a relative directory inside its repository: no leading `/`, no `.` or `..` segment, no backslash.

#### Seven lint codes

- New codes for the `[lint]` table, with their defaults:

| Code | Level | Meaning |
| :-- | :-- | :-- |
| `reference-not-mounted` (`reference_not_mounted`) | `info` | the repository a name stands for is not present here, so the target is not checked |
| `reference-missing` (`reference_missing`) | `warn` | the root is present and the target is not |
| `reference-undeclared` (`reference_undeclared`) | `warn` | a `name:path` whose name no `[references]` table declares |
| `reference-local-only` (`reference_local_only`) | `info` | a committed bundle references a bundle only the local file declares |
| `config-misplaced-key` (`config_misplaced_key`) | `warn` | a key in the wrong file; it is ignored |
| `config-local-tracked` (`config_local_tracked`) | `warn` | git tracks the local config file |
| `bundle-config-invalid` (`bundle_config_invalid`) | `error` | a mounted bundle's own config, or a checkout's root config, does not decode; or a checkout's bundle (or its config) is a link that leaves the checkout |

#### New exports

- `Access`, `Reference` (with the `NamedReference` type) and `RepoIdentity` are exported. `LintLevel` and `LintTable` move into their own module and are still exported from the package.
- Part of [#443][#443]; delivers [#447][#447].

#### Fetch URL and branch for a checkout

- `[checkouts.<name>]` accepts two new optional keys, and the config JSON Schema describes them:

- `url`: where to fetch the repository from when that is not the https URL derived from `repo`: an ssh or scp address, a mirror, GitHub Enterprise, a local path or a `file://` URL. `repo` stays the identity references resolve against.

- `branch`: the branch the checkout follows; the default is the remote's default branch.

- The schema stays at version 1.0, and both keys are optional.

#### Refusals

- `url` is refused when it is empty, starts with `-` (git would read it as an option) or uses the `ext::` or `fd::` transports, which run a command.
- `branch` must be a name git accepts for a branch, so `HEAD` and names with control characters or a leading `-` are refused.

### Bug Fixes

- File offsets for frontmatter now count a leading byte order mark, so a diagnostic range in a file that starts with one lands on the right character.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.31.0 | ^0.34.0 |
| @effected/markdown | peerDependency | updated | ^0.32.0 | ^0.34.0 |
| @effected/schemastore | peerDependency | updated | ^0.33.0 | ^0.35.0 |
| @effected/toml | peerDependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/walker | peerDependency | updated | ^0.32.0 | ^0.33.0 |
| @effected/git | peerDependency | added | — | ^0.36.0 |
| @effected/kit | peerDependency | added | — | ^0.15.0 |

[#443]: https://github.com/spencerbeggs/okfit/issues/443

[#445]: https://github.com/spencerbeggs/okfit/issues/445

[#446]: https://github.com/spencerbeggs/okfit/issues/446

[#447]: https://github.com/spencerbeggs/okfit/issues/447

[#452]: https://github.com/spencerbeggs/okfit/issues/452

## 0.16.0

### Features

#### Confined reads

- `Bundle.load` now reads every file confined at the moment of reading, so a symlink swapped in after the walk cannot pull outside content into a bundle (#460). The primitives are public:

- `readConfinedBytes` and `readConfinedString` read a file only if it still resolves inside the bundle root

- `ConfinementError` is the failure, with a reason of `outside`, `unresolvable` or `changed`

- `IndexDocument` and `LogDocument` carry an optional `source`: the text the load read, without a leading BOM.

- `changedWhileRead(subject)` is the one spelling of the transient wording, `"<subject>" changed while it was read; try again`, which `ConfinementError` and the CLI, engine and MCP messages share.

- A file that changed while it was being read becomes a `read-changed` diagnostic instead of a load failure.

#### New `read-changed` lint

- The `read-changed` code (lint key `read_changed`, default `warn`) reports a file that changed while the bundle was read. The `[lint]` table now has 44 keys.
- New `DiagnosticRange.forFrontmatterKey(document, path)`, the range of a written mapping key, for an edit whose value has no text of its own (#467)
- New `Concept.isAbsent(value)`, the OKF 0.3 rule that `undefined`, `null`, an empty string and an empty list read as absent (#466)
- New `GENERATED_AT_TOLERANCE_TEXT` export, the tolerance in words. Every message that names the `generated.at` tolerance now reads it from `GENERATED_AT_TOLERANCE`, so the two cannot drift apart. No message text changes (#506)

### Bug Fixes

- `symlink-escape` now also covers a directory symlink that resolves out of the bundle, and any link that cannot be resolved (dangling, a loop, or unreadable). A pruned name (`node_modules` by default) is silent for a file link too: the link is never read or reported. Hidden names are reported only with `includeHidden`
- `missing-index` no longer fires for a directory whose `index.md` exists but failed to load; the load failure is reported once instead (#512)
- `missing-index` is not reported for a directory whose `index.md` was refused as `read-changed`; only `read-changed` reports it
- The `generated-at-future` lint message and its description in `schemas/1.0/config.json` now say to run `okfit sync`, which re-stamps it to now (commit any edits to it first)
- A source's `usage_window` is decoded key by key, so a good `from` beside a bad `to` is kept and only the bad key is reported (#461)
- `broken-links` now checks the `#heading` of a path field (`superseded_by`, `resource`, `sources[].resource`, `computation`, `executor.resource`, `attester.resource`) against its target concept, as it does for a body link (#463)
- `generated-missing` now fires for a `generated` written without a readable `generated.by` (`generated: {}`, no `by`, a non-mapping) and for a concept with only a legacy `timestamp`, each with a message that says to set `generated.by` by hand, because `okfit sync` cannot fill either in (#466)
- `generated-missing` no longer promises that `okfit sync` will create the block for a `generated` written as `""`, `[]`, `!!null` or `&a ~`, or in a flow-style frontmatter block, or as an explicit `? generated` key: those get the hand-edit message (#466)
- A diagnostic for a bare `key:` or a tagged empty value (`generated: !!null`) now points at the key's own line instead of the first line of the frontmatter; `DiagnosticRange.forFrontmatterPath` still returns only a value's own text
- An unquoted root `okf_version` such as `0.10` is read as written (0.10, current) instead of as YAML's number 0.1, which kept the v0.2 fallbacks; unquoted text that is not a `<major>.<minor>` pair (`.2`, `1e1`) declares that text and reads as current; the warning shows the written value and says to quote it (#467)
- The `broken-links` and `generated-missing` descriptions in the config JSON Schema now say what they report
- A symbolic link in the bundle to a device, FIFO or socket stays silent and is never read. `@effected/walker` 0.32 now reports such links, and without this fix one that points out of the bundle (`notes.md -> /dev/null`) was misreported as a `symlink-escape` directory link.

### Refactoring

- An unquoted `okf_version` is read from its source text through `@effected/yaml`'s `YamlScalar.sourceText` instead of slicing offsets by hand. Output is unchanged.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.29.0 | ^0.31.0 |
| @effected/markdown | peerDependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/walker | peerDependency | updated | ^0.30.0 | ^0.32.0 |
| @effected/yaml | peerDependency | updated | ^0.30.0 | ^0.31.0 |

## 0.15.0

### Breaking Changes

- `[bundle] non_concepts` now rejects a glob whose `[` or `{` never closes. A config such as `non_concepts = ["[a-"]` that loaded before now fails to load. To match the character itself, write `'\['` in single quotes or `"\\["` in double quotes.

- `OKF_SPEC_VERSION` is now `"0.3"`, and `OkfitConfig.DEFAULTS` no longer carries `okf_version`. The `okf_version` config key now only fills a root `index.md` that declares no version; a bundle's own declaration is never overwritten.

- Required keys are judged more strictly: a required key written as null, an empty string or an empty list is reported by `required-key-missing` with the message "is empty". By the same alignment, `field-value-unknown` no longer fires on an empty value, and `generated-missing` now fires on `generated: ""` or `[]`. A single-mapping frontmatter family whose every key was dropped as malformed now reads as absent instead of an empty object.

- `LintCode` gains the literals `resource-outside-project`, `superseded-by-orphan` and `superseded-by-unresolved`. A consumer that holds an exhaustive `Record<LintCode, ...>` or switches over every code must add them.

- `Derive.trustTier` now follows OKF 0.3 §5.3: it counts only current verification events, for every bundle whatever `okf_version` it declares. An event is current when it is dated at or after the concept's `generated.at`, or when `generated` or `generated.at` is absent. Earlier events stay in the file as history and count for nothing, so a concept's tier can drop after its content changes. Re-run `okfit verify` on concepts that now report a lower tier or the new `verified-before-change` warning.

#### Markdown without frontmatter or `type` is skipped, not an error

- Per OKF v0.3 §3.2, a `.md` file with no frontmatter or no `type` is no longer a conformance error. It is skipped with a warning: `frontmatter-missing` or `type-missing` (default `warn`; configure with the `frontmatter_missing` and `type_missing` keys). A bundle that holds a README no longer exits 2. A frontmatter block that is a YAML list or scalar is still a conformance error, now reported as `frontmatter-unparseable`.

#### Tolerant reading of values (OKF v0.3 §11.2)

- `null`, an empty string and an empty list read as absent.
- A single item reads as a list of one for `tags`, `sources`, `verified` and `parameters`.
- An entry is ignored only when it lacks a required key (`entry-ignored`); a malformed optional key is dropped alone (`value-malformed`); a value outside its vocabulary is kept (`value-unknown`, today `status`).
- These are warnings, so a bundle whose only errors were `family-invalid` on spec-defined values now exits 0. `family-invalid` remains an error only for okfit's own `x-okfit-integrity` family.

#### Type-level breaks

- `ConformanceCode` loses `frontmatter-missing` and `type-missing`; both are now `LintCode` members.
- `Derive.status` returns `DerivedStatus`, which adds `unknown`. `Staleness` gains `malformed`. `PathField` gains `superseded_by`.
- `Timestamp` accepts a date-only value (`YYYY-MM-DD`, read as midnight UTC) everywhere it is used.
- `superseded_by` moves out of `Concept.extensions` into a typed field. A bundle that already used it as an extension key now gets a graph edge, and a `broken-links` warning when its target is missing.

#### Tolerant reading can raise a trust tier

- A `verified` list with one good and one bad entry used to be dropped whole, so the concept read as unverified. It now keeps the good entry and warns about the bad one, so the concept can reach a higher trust tier than before.

#### Other behavior changes

- A symbolic link that resolves outside the bundle root is not listed or read (`symlink-escape`, warn).

- `UsageWindow.from` and `to`, `ComputationExecutor.resource` and `receipt`, and `ComputationAttester.resource` are now optional.

- `LoadedConcept.computationBody` is, for a bundle that declares OKF 0.3 or later, the code of the first fenced block in the `Computation` section at any heading level. For 0.2 or undeclared bundles it is unchanged.

- A bare link or path-field value falls back to the bundle root only for a bundle that declares 0.2 or earlier, or nothing.

- okfit's integrity block moves under the OKF v0.3 producer prefix: the frontmatter key is now `x-okfit-integrity` (same shape: `generated.body`, `verified.{by,at,content}`). A concept that still carries a bare `integrity` block no longer decodes into `Concept.integrity`, so okfit does not see its recorded digests or verifications. `Concept.integrity` and the `Integrity` classes keep their names.

- Run `okfit sync` once per bundle to rename the key in place. Until then, earlier verifications report as no longer current.

### Features

- New lint `generated-at-future` (config key `[lint] generated_at_future`, default `warn`). It fires on a `generated.at` more than 5 minutes later than now. A second message says when `okfit sync` will not re-stamp it, because re-stamping would make a verification count.
- `LintCode` gains `generated-at-future`; an exhaustive `Record<LintCode, ...>` needs the new member.
- New exports `GENERATED_AT_TOLERANCE`, `generatedAtIsFuture` and `verificationBlockingRestamp`.
- `ValidateOptions` takes a `configPath`, which messages that name the config file print.
- `OkfitConfig.read` reports every invalid key in one error, not only the first.
- New lint `computation-missing` (config key `[lint] computation_missing`, default `warn`). It fires on an Attested Computation that has no `computation` key and no computation under the bundle's declared reading.
- New lint `config-okf-version-stale` (config key `[lint] config_okf_version_stale`, default `warn`). It fires when the config sets `okf_version` and the bundle-root `index.md` declares a different one.
- Three new lint codes: `resource-outside-project` (default `info`), `superseded-by-orphan` and `superseded-by-unresolved` (default `warn`). The config schema document gains their keys (thirty-eight in all); the schema version stays `1.0`.
- New public API: `Graph.replacement`, `Derive.malformedStaleAfter` with the `MalformedStaleAfter` type, `RenderIndexOptions.metadata`, and `Bundle.parseDocument`, which returns a `Result` of `@effected/markdown`'s `MarkdownDocument` or `MarkdownParseError`.
- For a bundle that declares 0.3, a computation fence nested in a list item or block quote is found.

#### Non-concept Markdown lint

- OKF 0.3 §3.2 allows Markdown files in a bundle that are not concepts, such as a `README.md`. okfit now lets a project say which ones.

- New config key `[bundle] non_concepts`: a list of globs, relative to the bundle root, naming the `.md` files that may be non-concepts. core sets no default. An invalid glob fails config validation.

- New lint `non-concept-unlisted` (config key `non_concept_unlisted`, default `warn`). It fires on a `.md` file that has no frontmatter or no `type` and matches no `non_concepts` glob. It stays silent when `non_concepts` is absent, so a project that does not opt in sees no change. `type-missing` and `frontmatter-missing` are unchanged. There are now forty lint keys.

```toml
[bundle]
non_concepts = ["**/README.md", "docs/notes/**"]
```

#### Reading a bundle as another OKF version would

- `Graph.resolve` takes an optional fifth argument, a `FallbackRule` (`"declared" | "legacy" | "current"`, now an exported type), to resolve a reference as an OKF 0.2 or 0.3 reader would, whatever the bundle declares. The default is unchanged.
- `Bundle.inlineComputation(document, reading)` reads an inline computation with the v0.2 or the v0.3 locator.
- New `Derive.isCurrent(concept, at)`, which answers whether a verification event at `at` is current. It reads only `generated`, so a caller without a whole concept can pass `{ generated }`.
- New `Derive.currentVerifications(concept)`, which returns the current `verified` entries in list order.
- New lint `verified-before-change` (default `warn`, config key `verified_before_change`; the config schema document now has thirty-nine keys, and the schema version stays `1.0`). It fires when events dated before the last change would have given a higher tier than the current ones, and names the newest event that lost its weight. Draft, deprecated and unknown-status concepts are exempt.
- New `OkfVersion` module: parse, compare, read a bundle's declared version, and the legacy gate.
- The root `index.md` may carry `title`, `description`, `license` and extension keys. `IndexDocument` exposes them and the raw frontmatter; the `index-metadata-invalid` lint checks them.
- `Derive.renderIndex` keeps existing root frontmatter (`RenderIndexOptions.frontmatter`).
- Date-only timestamps read as the start of that day in UTC.
- `superseded_by` is a typed field, a path field and a graph edge.
- `DerivedStatus` adds `unknown`, and `Derive.rawStatus` returns the raw value. `Staleness` adds `malformed`.
- `team:` is a known actor scheme, and `actor-prefix-unknown` also checks `sources[].author`.
- `EntryPaths` and `Concept.entryPath` give the YAML position of each kept list entry.
- `computation-runtime-missing` also fires when `runtime` is present but unreadable.
- New exports `INTEGRITY_KEY` (`"x-okfit-integrity"`) and `OKFIT_KEY_PREFIX` (`"x-okfit-"`), the single source for every reader and writer of okfit's keys.
- Lint rule descriptions name `x-okfit-integrity` and `x-okfit-renders` in place of the old spellings.

### Bug Fixes

- The `config-okf-version-stale` message names the config file. It no longer offers an unparsable version as the value to set.
- `require-verified-unmet` on a concept with an unknown status now names a way out (set the status first, or verify with `okfit verify --stable` or `--draft`) instead of the bare "requires a verified entry" message.
- The `computation-missing` messages now match how the bundle is read, as OKF 0.2 or 0.3. The description of its config key says the same.
- When `non_concepts` is empty, the `non-concept-unlisted` message says the list allows no non-concept file.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/markdown | peerDependency | updated | ^0.29.0 | ^0.30.0 |

## 0.14.0

### Features

- Adds the `resource-ignored` (default `error`) and `resource-untracked` (default `warn`) lint codes and their `[lint]` keys `resource_ignored` and `resource_untracked`, for a `resource` or `sources[].resource` that exists locally but is gitignored or not tracked by git. The config JSON Schema is regenerated.

## 0.13.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/glob | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/walker | peerDependency | updated | ^0.29.0 | ^0.30.0 |

## 0.13.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/glob | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/schemastore | peerDependency | updated | ^0.32.0 | ^0.33.0 |
| @effected/walker | peerDependency | updated | ^0.28.0 | ^0.29.0 |

## 0.13.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/walker | peerDependency | updated | ^0.27.0 | ^0.28.0 |

## 0.13.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/glob | peerDependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/jsonc | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/markdown | peerDependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/schemastore | peerDependency | updated | ^0.31.0 | ^0.32.0 |
| @effected/source | peerDependency | updated | ^0.4.0 | ^0.5.0 |
| @effected/toml | peerDependency | updated | ^0.19.1 | ^0.20.0 |
| @effected/walker | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/yaml | peerDependency | updated | ^0.29.0 | ^0.30.0 |
| effect | peerDependency | updated | ~4.1.2 | ~4.1.0 |

[#370][#370]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#370]: https://github.com/spencerbeggs/okfit/pull/370

## 0.13.1

### Bug Fixes

- The `footnote-undefined` lint reads the markdown parser's unresolved footnote markers, so an escaped `\[^x]`, a label that differs only in case from its definition (`[^Foo]` against `[^foo]:`), and an indented or list-item definition no longer warn. These were false positives, and markdownlint MD052 agrees.
- The `footnote-source-unknown` lint reads parsed references and definitions instead of matching text, with identical results on every fixture. An escaped marker is no longer checked.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/glob | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/schemastore | peerDependency | updated | ^0.30.0 | ^0.31.0 |
| @effected/walker | peerDependency | updated | ^0.25.1 | ^0.26.0 |

[#367][#367]

### Maintenance

- Actor allow-list matching, posix path arithmetic and frontmatter fence detection now use the effected kit's `Wildcard`, `PosixPath` and `FrontmatterSource.split`, with no change in behavior. [#367][#367]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#367]: https://github.com/spencerbeggs/okfit/pull/367

## 0.13.0

### Breaking Changes

- The `broken-links` lint now resolves a `#fragment` against `github-slugger` slugs. Each space in a heading becomes one hyphen with no trimming or collapsing, underscores and combining marks are kept, and repeated headings always get unique slugs.

#### Migrating

- A link written to the old form now reports `broken-links`. The diagnostic names the new anchor, so each one can be fixed from its own message:

```text
Link target "b.md#a-b" exists but has no heading "#a-b"; did you mean "#a--b"?
```

- Run `okfit validate` after upgrading to find them. Headings with an em dash, an ampersand or an underscore are the likely ones: `## A — B` is now `#a--b`, and `## foo_bar` is now `#foo_bar`.

- Parity is with `github-slugger`, not with GitHub itself, whose algorithm is not public. [#362][#362]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/glob | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/jsonc | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/markdown | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/schemastore | peerDependency | updated | ^0.29.0 | ^0.30.0 |
| @effected/source | peerDependency | updated | ^0.3.0 | ^0.4.0 |
| @effected/toml | peerDependency | updated | ^0.19.0 | ^0.19.1 |
| @effected/walker | peerDependency | updated | ^0.25.0 | ^0.25.1 |
| @effected/yaml | peerDependency | updated | ^0.28.0 | ^0.29.0 |

[#362][#362]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#362]: https://github.com/spencerbeggs/okfit/pull/362

## 0.12.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/glob | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/jsonc | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/markdown | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/schemastore | peerDependency | updated | ^0.28.0 | ^0.29.0 |
| @effected/source | peerDependency | updated | ^0.2.0 | ^0.3.0 |
| @effected/toml | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/walker | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/yaml | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| effect | peerDependency | updated | ~4.1.1 | ~4.1.2 |

[#357][#357]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#357]: https://github.com/spencerbeggs/okfit/pull/357

## 0.12.0

### Breaking Changes

- `Derive.renderIndex` and `Derive.synthesizeIndex` now render `index.md` through `@effected/markdown`'s emitter instead of string templates. Titles and descriptions are escaped only where markdown would read them as syntax (`node_modules` stays as written, `<pkg>` becomes `\<pkg>`), a link target containing a space is written in angle brackets, and the root frontmatter is emitted as `okf_version: '0.2'`. The parsed entries are unchanged. Existing `index.md` files are rewritten to the new form the next time `okfit sync` runs. [#354][#354]

### Bug Fixes

- `Graph.fromBundle` now ranges each frontmatter edge at its own field, found by its YAML path (`resource`, `sources[i].resource`, `computation`, `executor.resource`, `attester.resource`). Before, a path that appeared twice, such as under both `resource` and `sources`, or earlier in a YAML comment, gave every edge the first occurrence's position. For a double-quoted value, the edge's range now covers the quotes, matching frontmatter lint diagnostics. [#354][#354]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/glob | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/jsonc | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/markdown | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/schemastore | peerDependency | updated | ^0.27.0 | ^0.28.0 |
| @effected/source | peerDependency | updated | ^0.1.0 | ^0.2.0 |
| @effected/toml | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/walker | peerDependency | updated | ^0.22.0 | ^0.24.0 |
| @effected/yaml | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| effect | peerDependency | updated | ^4.0.0 | ~4.1.1 |

[#354][#354]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#354]: https://github.com/spencerbeggs/okfit/pull/354

## 0.11.8

### Bug Fixes

- Diagnostic positions that land on the `\n` of a `\r\n` line ending no longer report character `-1`.
- `DiagnosticRange.fromOffset` clamps an offset past the end of the text to the end, and throws a `RangeError` for a non-integer offset. [#339][#339]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/glob | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/jsonc | peerDependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/markdown | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/schemastore | peerDependency | updated | ^0.26.0 | ^0.27.0 |
| @effected/toml | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/walker | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/yaml | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/source | peerDependency | added | — | ^0.1.0 |

[#339][#339]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#339]: https://github.com/spencerbeggs/okfit/pull/339

## 0.11.7

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.20.0 | ^0.21.0 |
| @effected/glob | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/walker | peerDependency | updated | ^0.20.0 | ^0.21.0 |

[#334][#334]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#334]: https://github.com/spencerbeggs/okfit/pull/334

## 0.11.6

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/walker | peerDependency | updated | ^0.19.0 | ^0.20.0 |

[#320][#320]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#320]: https://github.com/spencerbeggs/okfit/pull/320

## 0.11.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/jsonc | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/markdown | peerDependency | updated | ^0.20.0 | ^0.22.0 |
| @effected/schemastore | peerDependency | updated | ^0.25.0 | ^0.26.0 |
| @effected/toml | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/yaml | peerDependency | updated | ^0.23.0 | ^0.25.0 |

[#316][#316]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#316]: https://github.com/spencerbeggs/okfit/pull/316

## 0.11.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/glob | peerDependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/jsonc | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/markdown | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| @effected/schemastore | peerDependency | updated | ^0.24.0 | ^0.25.0 |
| @effected/toml | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/walker | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| @effected/yaml | peerDependency | updated | ^0.22.0 | ^0.23.0 |

[#310][#310]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#310]: https://github.com/spencerbeggs/okfit/pull/310

## 0.11.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/markdown | peerDependency | updated | ^0.18.0 | ^0.19.0 |

[#303][#303]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#303]: https://github.com/spencerbeggs/okfit/pull/303

## 0.11.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/glob | peerDependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/jsonc | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/markdown | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/schemastore | peerDependency | updated | ^0.23.0 | ^0.24.0 |
| @effected/toml | peerDependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/walker | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/yaml | peerDependency | updated | ^0.21.0 | ^0.22.0 |

[#300][#300]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#300]: https://github.com/spencerbeggs/okfit/pull/300

## 0.11.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/glob | peerDependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/jsonc | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/markdown | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/schemastore | peerDependency | updated | ^0.22.0 | ^0.23.0 |
| @effected/toml | peerDependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/walker | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| @effected/yaml | peerDependency | updated | ^0.20.0 | ^0.21.0 |

[#292][#292]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#292]: https://github.com/spencerbeggs/okfit/pull/292

## 0.11.0

### Features

#### Link resolution

- `Graph.resolve(bundle, from, raw)` resolves one reference the way the link graph does and reports which rule matched (`via`: rooted, file-relative or bundle-root-relative).

### Bug Fixes

#### Missing directory indexes

- `missing-index` now also flags a directory that holds no concept itself but is the ancestor of one, which its parent index links to. `Derive.indexDirectories(bundle)` lists every directory that owes an `index.md`. [#284][#284]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#284]: https://github.com/spencerbeggs/okfit/pull/284

## 0.10.0

### Breaking Changes

- `[actors].humans` entries decode as the new `ActorPattern` type instead of `Actor`, so they may be id globs such as `human:spencer*`. Code that read `config.actors.humans` as `ReadonlyArray<Actor>` now receives `ReadonlyArray<ActorPattern>`.

- The `BodySha256` export is removed. Digests now live in an okfit-owned top-level `integrity` frontmatter family, modeled by the new `Integrity` and `Digest` exports.

- Migrate imports of `BodySha256` to `Digest` (a 16-hex truncated SHA-256) and read generated digests from `integrity.generated.body` instead of `generated.body_sha256`.

### Features

- New `Integrity` frontmatter family holding `generated.body` and `verified { by, at, content }`
- New `verified-drift` lint, registered with a default severity of `warn`, for concepts edited after they were verified [#278][#278]
- New `ActorPattern` schema and the `Actor.matches`, `Actor.allowed` and `Actor.isPattern` helpers for `[actors].humans` allow-lists
- New `actor-email` lint (default `warn`) for an actor carrying an email address in a concept or in `[actors].humans`
- New `verified-actor-unknown` lint (default `warn`) for a human verifier that a non-empty `[actors].humans` does not list
- The verified-drift lint also fires when the bound verifier is not in a non-empty \[actors\].humans [#281][#281]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/glob | peerDependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/jsonc | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/markdown | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/schemastore | peerDependency | updated | ^0.21.0 | ^0.22.0 |
| @effected/toml | peerDependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/walker | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/yaml | peerDependency | updated | ^0.19.0 | ^0.20.0 |
| effect | peerDependency | updated | 4.0.2 | 4.0.2 |

[#282][#282]

[#277][#277]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#277]: https://github.com/spencerbeggs/okfit/pull/277

[#278]: https://github.com/spencerbeggs/okfit/pull/278

[#281]: https://github.com/spencerbeggs/okfit/pull/281

[#282]: https://github.com/spencerbeggs/okfit/pull/282

## 0.9.2

### Bug Fixes

- Broken-link anchor diagnostics now name the candidate headings: the message offers `did you mean "#slug"?` when a close match exists, lists the target's headings otherwise, and says the target has no headings when it has none. [#267][#267]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#267]: https://github.com/spencerbeggs/okfit/pull/267

## 0.9.1

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | peerDependency | updated | ^0.20.0 | ^0.21.0 |

[#251][#251]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#251]: https://github.com/spencerbeggs/okfit/pull/251

## 0.9.0

### Features

- Add three lint codes to `LintCode` and the `[lint]` config table: `publication-drift` (default `warn`), `publication-orphan` (default `error`), and `surface-unmatched` (default `warn`).
- Regenerate the published config JSON Schema so editors accept the new severities. [#237][#237]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#237]: https://github.com/spencerbeggs/okfit/pull/237

## 0.8.5

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | peerDependency | updated | ^0.18.0 | ^0.20.0 |

[#235][#235]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#235]: https://github.com/spencerbeggs/okfit/pull/235

## 0.8.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/glob | peerDependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/jsonc | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/markdown | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/schemastore | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| @effected/toml | peerDependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/walker | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/yaml | peerDependency | updated | ^0.18.0 | ^0.19.0 |
| effect | peerDependency | updated | 4.0.0-rc.118 | ^4.0.0 |

[#225][#225]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#225]: https://github.com/spencerbeggs/okfit/pull/225

## 0.8.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/walker | peerDependency | updated | ^0.13.0 | ^0.14.0 |

[#203][#203]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#203]: https://github.com/spencerbeggs/okfit/pull/203

## 0.8.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/schemastore | peerDependency | updated | ^0.16.0 | ^0.17.0 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.8.1

### Bug Fixes

- Kept the `pattern` constraints for actors, timestamps, generated sha256 values and the config `stale-after` field in generated JSON Schema, which `effect` rc.118 would otherwise drop [#196][#196]

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/glob | peerDependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/jsonc | peerDependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/markdown | peerDependency | updated | ^0.12.0 | ^0.14.0 |
| @effected/schemastore | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| @effected/toml | peerDependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/walker | peerDependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/yaml | peerDependency | updated | ^0.17.0 | ^0.18.0 |
| effect | peerDependency | updated | 4.0.0-rc.117 | 4.0.0-rc.118 |

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#196]: https://github.com/spencerbeggs/okfit/pull/196

## 0.8.0

### Features

#### Lint and profile diagnostics now range at the offending value

- `Diagnostic.range` and `ProfileDiagnostic.range` used to anchor at the whole frontmatter block. They now anchor at the specific value a rule is complaining about — the `type` value for `unknown-type`, the `stale_after` value for `stale`, the offending value for `field-value-unknown`, and so on — falling back to the frontmatter block only when a rule has no more precise path (an absent key, or a bundle-level check with no concept to point at). A quoted scalar's range includes its delimiting quotes, since the underlying YAML parse reports it that way.

- The new entry point is a public static:

```ts
import { DiagnosticRange } from "@okfit/core";

const range = DiagnosticRange.forFrontmatterPath(document, ["generated", "at"]);
```

- It returns `undefined` when the document has no frontmatter block at all, and falls back to the whole-block range when the named path can't be found. `@okfit/profiles` and `@okfit/engine` both consume it to range their own diagnostics; see their changesets. [#179][#179]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#179]: https://github.com/spencerbeggs/okfit/pull/179

## 0.7.4

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/glob | peerDependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/jsonc | peerDependency | updated | ^0.12.0 | ^0.13.0 |
| @effected/markdown | peerDependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/schemastore | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| @effected/toml | peerDependency | updated | ^0.8.0 | ^0.9.0 |
| @effected/walker | peerDependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/yaml | peerDependency | updated | ^0.16.0 | ^0.17.0 |
| effect | peerDependency | updated | 4.0.0-rc.116 | 4.0.0-rc.117 |

[#173][#173]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#173]: https://github.com/spencerbeggs/okfit/pull/173

## 0.7.3

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/walker | peerDependency | updated | ^0.10.0 | ^0.11.0 |

[#169][#169]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#169]: https://github.com/spencerbeggs/okfit/pull/169

## 0.7.2

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/glob | peerDependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/jsonc | peerDependency | updated | ^0.11.0 | ^0.12.0 |
| @effected/markdown | peerDependency | updated | ^0.10.0 | ^0.11.0 |
| @effected/schemastore | peerDependency | updated | ^0.13.0 | ^0.14.0 |
| @effected/toml | peerDependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/walker | peerDependency | updated | ^0.9.0 | ^0.10.0 |
| @effected/yaml | peerDependency | updated | ^0.15.0 | ^0.16.0 |
| effect | peerDependency | updated | 4.0.0-rc.115 | 4.0.0-rc.116 |

[#162][#162]

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#162]: https://github.com/spencerbeggs/okfit/pull/162

## 0.7.1

### Bug Fixes

- fixes pnpm v12 clsure issues

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.7.0

### Features

#### The config JSON Schema contract, whole

- Core now owns every part of the config file's JSON Schema, beside the `okfitConfigDocumentFields` struct that defines its shape:

- `CONFIG_SCHEMA_VERSION` (`"1.0"`), the schema's `major.minor` label.

- `okfitConfigSchemaHost`, the hosted identity, whose `versions` derive from that label; and `SCHEMA_DIRECTIVE`, the `#:schema` line a config file opens with. Both moved here from `@okfit/engine`.

- The schemastore build itself (`lib/configs/schemastore.config.ts`, `pnpm schema:build` / `schema:check`), which publishes the document to the repo's `schemas/` tree. The published document is unchanged.

- `@effected/schemastore` is a new peer dependency. [#139][#139]

#### New lint rule: `generated-missing`

- A concept with no `generated:` block is now flagged at validate time when `actors.agent` is configured, instead of surfacing only as a skip in `okfit sync`'s post-commit output. Configure its severity under the `[lint]` table's new `generated_missing` key (default `"warn"`); the rule is silent when `actors.agent` is unset.

```toml
[lint]
generated_missing = "warn" # or "error" / "off"
```

- The config JSON Schema is regenerated to include the new key. [#141][#141]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#139]: https://github.com/spencerbeggs/okfit/pull/139

[#141]: https://github.com/spencerbeggs/okfit/pull/141

## 0.6.0

### Maintenance

- Changes generation and URL of schema to `@okfot/engine` package.

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

## 0.5.0

### Features

#### Two new lint codes

- `status-missing` (`lint.status_missing`, default `"off"`) reports a concept that carries neither `status` nor a `verified` entry, since the spec reads an absent `status` as `stable` and that silently hides an unfinished concept.
- `source-resource-missing` (`lint.source_resource_missing`, default `"warn"`) reports a `resource` or `sources[].resource` value that does not resolve to a file, either in the bundle or on disk relative to the concept.

#### `broken-links` checks link fragments

- A link like `[Foo](./bar.md#section)` is now flagged when `bar.md` exists but has no `#section` heading, not only when the target file itself is missing.

### Bug Fixes

- `footnote-undefined` and `footnote-source-unknown` no longer misreport a footnote-shaped token (`[^1]`) that appears inside an inline code span or a fenced code block as an actual footnote reference.
- Generated `index.md` entries now backslash-escape markdown-active characters (``\ < > * _ ` [ ]``) in a concept's title and description, so text containing them renders as literal characters instead of being interpreted as emphasis or inline HTML. [#120][#120]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#120]: https://github.com/spencerbeggs/okfit/pull/120

## 0.4.1

### Bug Fixes

- `footnote-source-unknown` now says the label must equal a `sources[].id` exactly and lists the declared ids, so a shortened label is a one-step fix [#90][#90]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#90]: https://github.com/spencerbeggs/okfit/pull/90

## 0.4.0

### Features

- New lint code `footnote-undefined` (default `warn`, configurable via `[lint].footnote_undefined`): flags a `[^label]` footnote reference in a concept's body that has no matching `[^label]: ...` definition line. Complements `footnote-source-unknown`, which only checks a label against `sources[].id`.

### Bug Fixes

- `require-verified-unmet` no longer fires on a concept with `status: draft` — a draft is unsettled by definition, so it is exempt from the type's `require_verified` requirement.
- Adapted to `@effected/walker` 0.9.0: an unreadable directory entry now carries the underlying `PlatformError` reason, and the `walk-unreadable` diagnostic names it instead of reporting the directory alone.
- The published config JSON Schema (`schemas/config/okfit-1.0.0.json`) closes every declared table again; since `effect@4.0.0-rc.113` left structs open by default it had temporarily accepted unknown keys inside declared tables. Unknown *top-level* keys remain permitted, unchanged. [#64][#64]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#64]: https://github.com/spencerbeggs/okfit/pull/64

## 0.3.1

### Documentation

- `Schema.toJsonSchemaDocument(okfitConfigDocumentFields)` now leaves declared tables open unless you pass `{ onExcessProperty: "error" }` — Effect's default flipped in rc.113. Pass the option to get the closed-table document the config schema contract describes. [#55][#55]

### Refactoring

- `lifecycle.default_stale_after` decodes through `SchemaGetter.transformEffect` (renamed upstream from `transformOrFail` in rc.113); no behaviour change.

### Dependencies

| Dependency | Type | Action | From | To |
| --- | --- | --- | --- | --- |
| @effected/config-file | peerDependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/glob | peerDependency | updated | ^0.5.0 | ^0.6.0 |
| @effected/jsonc | peerDependency | updated | ^0.9.0 | ^0.11.0 |
| @effected/markdown | peerDependency | updated | ^0.9.1 | ^0.10.0 |
| @effected/toml | peerDependency | updated | ^0.6.0 | ^0.7.0 |
| @effected/walker | peerDependency | updated | ^0.7.0 | ^0.8.0 |
| @effected/yaml | peerDependency | updated | ^0.14.0 | ^0.15.0 |
| effect | peerDependency | updated | 4.0.0-rc.112 | 4.0.0-rc.115 |

- Moves to `effect@4.0.0-rc.115`; the `effect` peer range and the `@effected/*` peer ranges advance with it.

### Thanks

Thanks to [@spencerbeggs](https://github.com/apps/spencerbeggs) for their contributions!

[#55]: https://github.com/spencerbeggs/okfit/pull/55

## 0.3.0

### Features

- `Generated` gained an optional `body_sha256` key, validated by a new
  `BodySha256` schema (a lowercase 64-character hex sha256). Core only
  holds the field — it never computes a digest itself, since hashing needs
  a capability core's no-Node-imports rule keeps out of this package.
  `@okfit/profiles`' `Derivation.bodyDigest` is what computes it, and
  `okfit sync` is what writes it.

### Bug Fixes

- `lint.generated_at_drift`'s default severity moved from `info` to `warn`
  (issue #19). A `generated.at` that no longer matches its last
  body-changing commit is a real signal once a bundle records
  `generated.body_sha256` — squash and rebase merges can no longer silence
  it by rewriting commit dates — so the published config schema
  (`schemas/config/okfit-1.0.0.json`) now documents `"warn"` as the
  default too. [#49][#49]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#49]: https://github.com/spencerbeggs/okfit/pull/49

## 0.2.0

### Features

- First usable release of `@okfit/core`: spec-level [Open Knowledge Format (OKF)](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md) v0.2 support for [Effect](https://effect.website) v4, with no Node-only imports and no opinions beyond the spec itself.

#### Config schema

- `OkfitConfig` decodes the spec 4.2 TOML shape end to end: `okf_version`, `bundle`, `lifecycle`, `actors`, `concepts`, `types`, `tags`, and `[lint]`'s sixteen severities. Unknown top-level keys are kept in `extensions` and flagged by `Validate.lint` rather than rejected. `lifecycle.default_stale_after` accepts `90d`, `12h`, `2w`, or `"90 days"`. `OkfitConfig.merge` deep-merges tables (arrays and scalars in `override` replace wholesale), so a caller composes `DEFAULTS < profile < file` itself. `okfitConfigDocumentFields` is the single source the published JSON Schema (`schemas/config/okfit-1.0.0.json`) is generated from.

```ts
import { OkfitConfig } from "@okfit/core";

const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, yield* OkfitConfig.read("/repo/.config/okfit.toml"));
```

#### Frontmatter schemas

- Typed schemas for every OKF frontmatter family: `Actor`, `Timestamp`, `Source`, `Generated`, `Verification`, `Status`, and `AttestedComputation`, plus `Concept` and `ConceptId` for a decoded concept document.

#### Bundle loading

- `Bundle.load({ root })` reads an entire OKF bundle and never fails on bad content — malformed files become `Diagnostic`s instead of thrown errors, so a caller always gets a bundle back.

#### Link graph

- `Graph.fromBundle` builds the concept link graph. A path-valued field or link whose resolved target lands outside the bundle root is treated as an external reference — no graph node, no `broken-links` diagnostic — exactly like a URL.

#### Derivation

- `Derive` computes trust tier and staleness, and renders `index.md`/`log.md` documents from bundle data (`Derive.renderLog` assembles a whole log from dated groups).

#### Validation

- `Validate.all` and `Validate.lint` run conformance checks and the sixteen `[lint]` rules against a loaded bundle and its merged config.

#### JSON Schema

- `lib/scripts/generate-schema.ts` publishes `schemas/config/okfit-1.0.0.json` from the config's own annotated struct, so editors and CI can validate `.okfit.toml` without depending on this package directly. [#16][#16]

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!

[#16]: https://github.com/spencerbeggs/okfit/pull/16

## 0.1.0

### Features

- Bootstrap the okfit monorepo with package skeletons for core, profiles, cli, mcp, plugin, and the Claude Code plugin.

### Thanks

Thanks to [@spencerbeggs](https://github.com/spencerbeggs) for their contributions!
