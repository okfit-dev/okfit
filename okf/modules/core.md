---
type: Module
title: Core
description: The no-internal-deps base package -- OKF frontmatter schemas, bundle loading, the link graph, derivation, and validation, with no opinions about bundle content.
status: stable
resource: ../../packages/core
x-okfit-kind: package
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: 496d2d73131195b4
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 1fe472e9a9195f4e
verified:
  - by: human:spencer
    at: 2026-12-30T16:15:30Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# Core

## Purpose

`@okfit/core` is the no-internal-deps base package; every other `@okfit/*`
package depends on it (`packages/core/CLAUDE.md:1-5`). It owns OKF
frontmatter schemas, bundle loading, the link graph, derivation (trust tier,
staleness, index and log rendering), and conformance validation.

## Rules and boundaries

- No Node-only imports: platform services (`FileSystem`, `Path`) come from
  the environment, so the same code runs in a CLI, in tests with
  `@effected/memfs`, and in a GitHub Action.
- Time is an explicit `now` argument, never a `Clock` dependency (D-10).
- No opinions beyond the spec: anything that says what a bundle *should*
  contain belongs in `@okfit/profiles` or a config file.
- Loading never fails on content -- bad files become diagnostics, not errors.

## Layout

`src/index.ts` is the public barrel and never exports from `internal/`. The per-family schema files -- `Actor.ts` (with `ActorPattern` and the `Actor.matches`/`allowed`/`isPattern` allowlist helpers), `Timestamp.ts`, `Source.ts`, `Generated.ts`, `Verification.ts`, `Status.ts`, `AttestedComputation.ts` -- sit alongside `Concept.ts`, `Bundle.ts`, `Graph.ts`, `Derive.ts`, and `Validate.ts` (the conformance tier, `Validate.conformance`, and `loadTimeLint`); `Check.ts`, `Facts.ts`, `OutsideFacts.ts` and `CoreChecks.ts` hold the check contract ([below](#the-check-contract-and-the-split-loader)); `Shape.ts` holds document shapes ([below](#document-shapes)). `OkfitConfig.ts` holds the spec 4.2 struct, `DEFAULTS`, `merge`, `scopedSeverityFor`, `severityFor`, `scopedMarkdownSettings`, `read`, the `OkfitConfigFile` tag, and the whole config JSON Schema contract -- `okfitConfigDocumentFields`, `CONFIG_SCHEMA_VERSION`, `okfitConfigSchemaHost`, `SCHEMA_DIRECTIVE` -- which `lib/configs/schemastore.config.ts` publishes to the repo-root `schemas/` tree via `pnpm schema:build` / `schema:check` (see [The engine version, not the producer version, is what a report is compared on](../decisions/comparable-version.md)). `LintTable.ts` holds the `[lint]` table and `DEFAULT_LINT`, split out of `OkfitConfig.ts`. `FileScope.ts` holds what an override selects (`FileKind`, `selectsFile`) and a scoped severity with its reading at a file (`severityAt`, `severitiesOf`); `MarkdownSettings.ts` does the same for the settings of the Markdown rules (`markdownSettingsAt`), over the same selectors in the same order; `CustomMarkdownRules.ts` reads the rules a module of a project exports (`readCustomMarkdownRules`, which refuses a name that is taken) and makes the check that runs them (`customMarkdownCheck`), without loading any module; `FamilyConfig.ts` says which lint keys set nothing (`unknownLintKeys` for one table, `unknownFamilyKeys` for `[lint]` and every override's `lint`). It is a module of its own because `CoreCode.ts` reaches `LintTable.ts` through `Namespace.ts`, so `LintTable.ts` cannot ask which families core owns. `RepoIdentity.ts` normalizes a repository to `host/owner/name` (idempotent, built on `GitRemote.parseIdentity` with `minSegments: 2` and `strict`); `Reference.ts` is the `name:path` parser with the name pattern and reserved schemes. The config struct also carries the bundle-set keys `repo`, `bundle.name`, `bundle_set`, `bundles`, `checkouts`, `references` and `contribute`, a reference's `path` that is rejected at decode unless it is a relative directory inside its repository, and `Diagnostic.ts` the seven bundle-set lint codes ([okfit config file schema](../interfaces/okfit-config-schema.md)). Core reads no disk and no git for any of it: resolving a reference and asking `origin` live in [Engine](engine.md). `@effected/git` (for `GitRemote`) and `@effected/kit` (for `DurationWords`, which words the `generated.at` tolerance) are peers of this package and dev dependencies; a frontmatter offset counts a leading BOM. `internal/` is the engine: `position`, `fence`, `walk`, `frontmatter`, `reserved`, `links`, `checks/` (the body of every lint, one file per family), `templates` (`packages/core/CLAUDE.md:17-26`). Posix path arithmetic is `@effected/walker`'s `PosixPath`, which never reads the working directory; actor allowlist matching is `@effected/glob`'s `Wildcard`; the fence state and the value offset are `@effected/markdown`'s `FrontmatterSource.split`, held to the `---` fence; and `footnote-undefined` reads the parser's `unresolvedFootnoteReferences`.

`internal/walk.ts` is now a thin adapter over `@effected/walker`'s
`descend(pattern, { onUnreadable: "record" })` rather than a hand-rolled
recursion (`packages/core/src/internal/walk.ts:62-92`): unreadable
subdirectories still become sorted `walk-unreadable` diagnostics (a file that changed under the read is `read-changed`, never `walk-unreadable`; a `.md` path that is a FIFO, a
socket or a device is `walk-unreadable` and is never opened, and one behind a link out of the bundle is
`symlink-escape`: the walker reports none of them, so the adapter sees them in the walker's own `lstat` and `stat`
answers), an
unreadable root fails with the `PlatformError` the walker recorded, which
`Bundle.load` maps to `BundleReadError`, and the walker's `links` report
(directory links it did not enter, dangling links) is passed through for
`internal/linkScan.ts` to turn into `symlink-escape`. A walk that descends past `maxDepth` (default 256,
`DEFAULT_MAX_DEPTH`) now fails typed with a new public
`BundleDepthExceededError { root, path, limit }`, added to the
`BundleLoadError` union (`packages/core/src/Bundle.ts:79`), instead of
being silently truncated -- the same D-9 argument that unreadable subtrees
are reported, never hidden. `maxDepth` must be a positive integer; `descend` treats
any other value as a defect, not a typed failure
(`packages/core/__test__/walk.test.ts:53`).

## Config rules

`OkfitConfig` is a `Schema.Struct` where every key is `optionalKey` except `extensions`; unknown top-level TOML keys land in `extensions` as a warning, never an error, since config only tightens the spec (`packages/core/CLAUDE.md:32`). `merge` is pure and never mutates -- arrays replace wholesale. Core exports only the `OkfitConfigFile` tag; discovery, XDG, and the layer belong to the CLI (`packages/core/CLAUDE.md:33`). `Bundle.load` needs `FileSystem` and `Path`; `OkfitConfig.read` needs `FileSystem`. `Graph.fromBundle` treats a path-valued field or link whose target, resolved from its concept's directory, lands outside the bundle root as an external reference: no graph node and no `broken-links` diagnostic, exactly like a URL (`packages/core/README.md:26`). `OkfitConfig.merge` deep-merges tables, applied `DEFAULTS < profile < file` by the caller (`packages/core/README.md:15-24`), with [the types and tags taken from other plugins](../interfaces/okfit-config-schema.md#pluginsname) under the profile; in the engine that caller is one function, which can also put [severity layers](engine.md#severity-layers) between the profile and the file. A type's `shape` is the one key with a merge rule of its own ([below](#document-shapes)). The `[lint]` table's seventy-seven keys, including `generated_at_drift`, `generated_missing`, `verified_before_change` (default `warn`) and the ten added for OKF v0.3 (`index_metadata_invalid`, `entry_ignored`, `value_malformed`, `value_unknown`, `frontmatter_missing`, `type_missing`, `symlink_escape`, `superseded_by_orphan` and `superseded_by_unresolved`, all default `warn`, and `resource_outside_project`, default `info`), and `non_concept_unlisted` (default `warn`, silent unless `[bundle] non_concepts` is set); three more, `computation_missing` (an Attested Computation with no computation; no `runtime` needed), `config_okf_version_stale` (the config's `okf_version` differs from the root index's; the message names the config file, and `--fix` never edits the config) and `generated_at_future` (a `generated.at` more than five minutes later than now, in `internal/checks/verification.ts`; `GeneratedAtFuture.ts` holds the five-minute tolerance, the text messages quote (`GENERATED_AT_TOLERANCE_TEXT`), and the check for a verification that a re-stamp would make count), all three default `warn`. The config file's path reaches `config-unknown-key` and `config-okf-version-stale` through `ConfigFileFacts.path` (`Facts.ConfigFile`), so they can name it; core reads nothing from it. All are enumerated in `okf/interfaces/okfit-config-schema.md`. `generated-missing` (issue #73, `internal/checks/actors.ts`) fires only when `actors.agent` is set and a concept's frontmatter has no `generated` block at all (or one written as null, `""` or `[]`) -- surfacing the gap at validate time instead of leaving it to `okfit sync`'s post-commit `skipped` report.

## Diagnostic ranges

Every lint body in `internal/checks/` that knows its field anchors
its diagnostic at the offending value's own range through the shared
mapper `internal/frontmatter.ts#frontmatterPathRange` (`@internal`,
built from the same YAML re-parse `rangeFor` always used) and its public
wrapper `Diagnostic.ts#DiagnosticRange.forFrontmatterPath`
(`@public`, for consumers outside core, such as `@okfit/profiles` and
`@okfit/engine`, that cannot reach an internal helper):
`unknown-type` anchors at the `type` value, `field-value-unknown` at the
offending field's value, `actor-prefix-unknown` at the offending actor
value (`verified[i].by`, `generated.by`, `sources[i].author`), `stale` at
`stale_after`, and `require-verified-unmet` at `status`. A rule with
nothing to point at — `required-key-missing`, `status-missing`,
`generated-missing` — anchors at the frontmatter block instead of a key
that is not there. `generated-missing` anchors at the block only when sync
would create the block (`generated` unwritten, a bare `generated:` or a plain
null); for a written `generated` the decoder ignores it anchors at the
`generated` key, and for a legacy `timestamp` at that key. A value with no
text (a bare `key:`, `key: !!null`) anchors a diagnostic at its key, and edits
still splice only into a value's own text (`DiagnosticRange.forFrontmatterPath`
never returns the key; `forFrontmatterKey` does). Bundle-level rules (`config-unknown-key`,
`missing-index`) stay range-less. A quoted YAML scalar's range includes
the surrounding quotes.

## The fix of a diagnostic

`DiagnosticFix.ts` is the [fix a diagnostic may carry](../decisions/fixes-on-diagnostics.md): `title`, `edits` (the kit's
`MarkdownEdit`, over the text the diagnostic's range is over), `safe` and an optional `group`. `DiagnosticFix.fits` says
whether the edits lie in a text, split no character or CRLF and do not overlap, `ordered` gives the order they are applied in,
and `applyAll` applies them in one pass. `MarkdownFixes.compose` puts the fixes of the `markdown` group together by
the kit's `MarkdownLint.applyFixes`. The markdown check gives the kit's edit to its findings, safe for the
rules it lists and where the edit reaches no code, HTML or line break. An emphasis marker's fix has the edit of the marker at
the other end too. `CoreChecks.shape` gives a `shape-section-missing` the `Shape.fix` edit as a suggestion.

## The integrity family

`Integrity.ts` defines `Digest` (a 16-character lowercase hex string),
`IntegrityGenerated { body }`, `IntegrityVerified { by, at, content }` and
`Integrity`, and `Concept` carries an optional `integrity` field holding the decoded top-level
`x-okfit-integrity` block, read as its own family, so a malformed block yields `family-invalid`
(now the only family that does; every other family reads key by key, see
"Reading OKF v0.3 bundles") for `x-okfit-integrity` only and never drops `generated`
or `verified`. Core only
holds the shape; it never computes a digest, since that would need a
hashing capability core's no-Node-imports rule keeps out of this package.
`Generated.body_sha256` remains a lenient optional legacy string, read only
as a migration fallback and never written, and the removed `BodySha256`
schema is gone from the barrel. `verified-drift` is a registered lint code
(`verified_drift` in the `[lint]` table, default `warn`). See [Every okfit
digest lives in one integrity family](../decisions/integrity-family.md) and
the [integrity frontmatter](../interfaces/integrity-frontmatter.md)
contract; the key carries the prefix OKF v0.3 section 4.1 asks of a producer (see
[okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md)).

## Reading OKF v0.3 bundles

Core reads OKF v0.3 bundles and still reads v0.2 ones. The pieces:

- **Declared version.** `OkfVersion` (`parse`, `compare`, `declared`,
  `legacyFallbacks`) reads the root index's `okf_version`; one gate decides
  whether the v0.2 root fallback and the legacy computation reading apply
  ([The declared OKF version gates the v0.2
  fallbacks](../decisions/declared-okf-version-gates-fallbacks.md)).
- **Root index metadata.** `IndexDocument` carries `title`, `description`,
  `license`, `metadata` and the raw `frontmatter` of the root index; a bad
  value is `index-metadata-invalid` ([The root index's metadata is read and
  kept](../decisions/root-index-metadata-is-kept.md)).
- **Tolerant reading.** Key-by-key decode with `entry-ignored`,
  `value-malformed` and `value-unknown`; `family-invalid` is only
  `x-okfit-integrity`; `Concept.entries` (`EntryPaths`) and `Concept.entryPath` give
  a kept entry's YAML path ([Loading never fails a concept for a bad
  family](../decisions/content-tolerant-loading.md)).
- **Confined reads.** `readConfinedBytes`, `readConfinedPrefix` (the first
  `maxBytes` of a file and its whole size, never holding more; it stays okfit's
  own read rather than the kit's `AtomicFile.readPrefix`, which cannot say
  `unresolvable` (a dangling link that stays inside the root is a plain
  `NotFound`, one that points out is `outside`) and does not compare the open
  file's `dev` and `ino` with the path) and
  `readConfinedString` (`ConfinedRead.ts`) open a file, resolve its path with `confineReal` and
  compare the open file's `dev` and `ino` with `lstat` of the real path, so a
  path swapped for a link out of the root, at the file or at a directory above
  it, is refused when it is read (`ConfinementError`), not only when it is
  checked. `Bundle.load` reads every Markdown file this way. A link at the
  file itself is refused even when it is swapped in during the read: a file
  that becomes a link out between the link check and the read is recorded
  `symlink-escape` and omitted, and one that changed under the read (the
  identity compare failed) is recorded `read-changed` (a warning, lint key
  `read_changed`), "changed while it
  was read; try again", a transient failure that is never labelled an escape.
  On Linux the open file's true path (`/proc/self/fd/<fd>`) must also lie under the root, so a race through a directory above the file cannot win there; on other platforms it can still win (okfit-dev/okfit#524).
  A hard link to a file under the root is a file under the root (OKF 0.3
  section 3.2). Writes stay a check then an atomic write.
- **Non-concept markdown.** `frontmatter-missing` and `type-missing` are
  lints that skip the file; `symlink-escape` refuses a file or
  directory link out of the bundle, and a link that cannot be resolved
  ([Markdown that is not a concept is skipped](../decisions/non-concept-markdown-is-skipped.md)).
- **Trust tier.** `Derive.trustTier` counts only current verification
  events (OKF v0.3 §5.3): an event whose `at` is equal to or later than
  `generated.at` by instant, or any event when `generated` is absent (§5.3);
  okfit reads a `generated` with no `at` the same way. An earlier event stays in the file as history and counts for
  nothing. The rule applies to every bundle, whatever version it declares
  (§11.2). `Derive.isCurrent` and `Derive.currentVerifications` are public.
  A `human:` current event gives `human-reviewed`; any other current event,
  `team:` included (§7), gives `machine-confirmed`. The lint
  `verified-before-change` (default `warn`) fires only when the tier dropped
  for that reason, and exempts draft, deprecated and unknown-status
  concepts; `require-verified-unmet` still means no `verified` entry at all,
  and for an unknown status its message names a working fix.
- **Status and staleness.** `Derive.status` returns `DerivedStatus`
  (`draft`, `stable`, `deprecated`, `unknown`); `Derive.rawStatus` returns
  the value as written. `Staleness` gains `malformed`, for a `stale_after`
  that cannot be read: never fresh, never stale.
  `Derive.malformedStaleAfter(bundle)` lists those concepts (`MalformedStaleAfter`
  `{ id, raw }`, sorted by id). Timestamps accept a date-only `YYYY-MM-DD` as
  the start of that day in UTC.
- **`superseded_by`.** A typed string field on `Concept`, a sixth path
  field (`PathField` `superseded_by`) and a graph edge, so `broken-links`
  reports a dangling one, or an anchor its target concept does not have, and
  the language server's document links and
  definition follow it. `superseded-by-orphan` fires on `superseded_by`
  without `status: deprecated`; `superseded-by-unresolved` fires when a
  deprecated concept's value resolves to an asset, an external value or the
  concept itself. `Graph.replacement(bundle, id)` walks a deprecated concept's
  chain through deprecated concepts and returns the first draft or stable
  concept, or `None` for a cycle, a dead end, a missing or non-concept target,
  or an end in an unknown status ([A deprecated concept's replacement is
  followed](../decisions/superseded-by-is-followed.md)).
- **Actors.** `team:` is a known scheme (`ActorForm` `team`);
  `actor-prefix-unknown` also checks `sources[].author`, and its message
  lists `human:`, `team:`, `process:` and the producer form.
- **Reading rules.** `Graph.resolve(bundle, from, raw, field?, rule?)` takes
  a fallback rule, `"declared"` (the default), `"legacy"` or `"current"`,
  and `Bundle.inlineComputation(document, rule)` takes the same, so the
  migration report can read one bundle both ways; the rule is applied per
  call and never cached ([The declared OKF version gates the v0.2
  fallbacks](../decisions/declared-okf-version-gates-fallbacks.md)).
  `[bundle] non_concepts` is a list of globs that decodes only if each
  compiles, and has no default; the lint that reads it is
  `non-concept-unlisted`.
- **Computation.** `computationBody` follows the §10.3 locator for a bundle
  declaring 0.3 or later, and finds a fence nested in a list item or block
  quote; `executor.resource`, `executor.receipt` and `attester.resource` are
  optional; `parameters` decode per entry. A single mapping whose every
  written known key was dropped (`usage_window`, `executor`, `attester`) reads
  as absent, even when it also has unknown keys; one with nothing dropped
  (`{}`, or only unknown keys) is kept. A source's own `usage_window` is
  decoded key by key like the top-level one, so a good key beside a bad one is
  kept.
- **Empty values.** `required-key-missing` treats a key written as null,
  `""` or `[]` as absent, with the message "is empty" (an unwritten key is "is
  missing"); `field-value-unknown` uses the same test, so an empty value is absent for
  both. `generated-missing` reads the decoded `generated`, so a `generated`
  the decoder ignores (`{}`, or a block with no readable `by`) also counts as
  none, with its own "set generated.by by hand" message, and so does a legacy
  `timestamp` alone, which sync cannot convert; sync creates only a block
  that is unwritten or a plain null, and skips `""`, `[]` and a tagged or
  anchored null (`!!null`, `&a ~`) as unsupported, so those get the hand-edit
  message too. `Concept.isAbsent` is the one absent test.
- **One document parse.** `Bundle.parseDocument(text)` returns
  `Result<MarkdownDocument, MarkdownParseError>`; `Bundle.load` and `okfit mv`
  both parse through it, so the two cannot disagree about what a file is.

## The plugin contract and scaffolds

`Plugin.ts` is the public plugin contract and `Namespace.ts` the leaf it and `Diagnostic.ts` share: types and schemas plus one frozen `Plugin` object, no Node import and no state. `Plugin.decode` is the one way to read a plugin's definition. It is strict, an unknown key being a problem, and it is total: it calls nothing the plugin gives and never throws. It reports every problem at once with its key path. `Plugin.CONTRACT` holds the contract majors, and `Plugin.qualify`, `isCode` and `bundlePathProblem` are the pure helpers; `PluginDefinition`, `ProfileDefinition` and `PluginApi` are what a plugin is written against. `PluginTable.ts` holds the `[plugins.<name>]` table of the config. The reserved namespaces and local names live in `Namespace.ts`, and `PROFILE_MAY_DEFAULT` in `LintTable.ts` says which `[lint]` keys a profile may default. What the contract promises a plugin author is [the plugin contract](../interfaces/plugin-contract.md); why it is shaped so is [the Decision](../decisions/declared-plugins.md). `LintConfig` is `[lint]` plus the `[lint.<plugin>]` sub-tables, and `unknownFamilyKeys` is the source of the `config-unknown-key` finding for a sub-table or key that no plugin of the bundle knows. What an old config still says in a form okfit no longer reads is kept in `OkfitConfig.replaced`, so the finding can name the new form. A profile may carry `overrides` and `markdown.rules`, the same schemas as the config's. `Scaffold.ts` renders a type's scaffold purely (`Scaffold.of`, `Scaffold.render`, `Scaffold.slug`): `{ file, text, pending }` or a typed error, with time and actor as arguments, and refuses control, bidi and other invisible characters in a value, a body or a file path. `Scaffold.pending` answers the `pending` of a render given the required options alone, by the same rule and with nothing rendered; `okfit context` lists it for each type. `Facts.TypeRules`, `Tags` and `Scaffolds` are the narrow config projections a check reads.

## Document shapes

`Shape.ts` is the structure a type's concept bodies hold, declared as `[types.<Name>.shape]`
([the keys](../interfaces/okfit-config-schema.md#typesnameshape)): the schema (`Shape.Declaration`, a table or `false`)
and five pure functions. `Shape.resolve` fills the defaults and computes the slugs each section matches by; it never
fails, and it notes what it set aside (a section with no heading, two sections with one slug, an `order` entry that names
no section). `Shape.compare` gives the departures of a `MarkdownOutline` from a resolved shape, each with its lint code and
range. `Shape.insertion` and `Shape.fix` give the edit that adds a missing section where `order` puts it, or the reason
there is none; no finding carries a fix. `Shape.message` is the text the check reports for a finding, so a front end that
offers a fix can tell which finding a diagnostic is about.

- **A derived scaffold body comes from the shape.** `Scaffold.of` writes the title, then the heading of each required
  section in the shape's order, for a type whose scaffold declares no body. A heading is written as text: its Markdown
  is escaped and its braces open no placeholder. So a shape edit that changes a required heading moves `Facts.Scaffolds`.
- **A declared heading holds no hidden character.** A `heading` or alias with a control character (a line break included), a
  bidi override, a zero-width space or another invisible character is refused at decode, since a message quotes it and a
  fix writes it. The refusal shows a marker and not the character. It is the rule for text and not the stricter one for
  paths, so the joiners and direction marks that Persian, Indic and emoji text need are allowed.
- **`false`, then a table, starts from nothing.** `internal/shapeMerge.ts` merges a type's `shape` and marks a table that
  follows `false`, so a profile merged under it later does not bring its sections back.
- **A misspelt shape key is a `config-unknown-key`**, named by the `shapeStrays` walker of `internal/unknownPaths.ts`.

## Prose and writing styles

`Prose.ts` reads a concept as prose over the kit's `MarkdownProse`. `Prose.of` answers a `DocumentProse`, whose `paragraphs` and `sentences` are built when first looked at, once. Each sentence has a name (`heading`, `procedure-step` for an item of a numbered list, `list-item`, `explanation`), its text, its number of words and its exact range in the source. Tables, blockquotes, footnote definitions and images are omitted, and a code span stays as one word. The kit splits the sentences; core's one addition is that a word in lower case may open a sentence when it holds a hyphen, a slash, a `#` or a digit, as `savvy-web/systems` does.

A sentence also has its `asides`: the texts in parentheses in it. Each counts as one word of the sentence and has a number of words of its own.

Three files hold the [writing styles](../interfaces/okfit-config-schema.md#bundle-style). All three are pure, and core declares no style and selects none:

- `StyleRule.ts` has the schemas of what a plugin writes: a group, a rule with its check, a style and the change a style makes to a rule. It refuses a pattern that is not valid or matches an empty text, and a text that a finding would cut.
- `StyleBook.ts` puts the rules of all plugins in one graph. `StyleBook.of` answers a book, which resolves a style, looks up a rule, a group or a word, draws the graph, and lists the mistakes of each plugin in `problems`. It runs a plugin's `style_graph` and refuses what that changes outside the plugin's own part.
- `Style.ts` reads a book for one bundle. `Style.resolve` gives the style a config selects, or nothing. `Style.levels` gives the levels its rules bring, and `Style.words` the rules that know a word. `Style.sentenceLength`, `Style.paragraphLength` and `Style.avoid` give the findings over a document's prose, each with its rule's id and level.

The checks and every lookup read the same resolved style, so they cannot disagree. Why rules are data is [a Decision](../decisions/style-rules-are-plugin-data.md).

## Codes and their sources

`CoreCode.ts` holds the code families core owns: `CORE_CODE_NAMESPACES` gives each family's name and report source in report order (today `markdown`), `MarkdownCode` is the schema of `markdown/<alias>`, a member of `DiagnosticCode`, and `coreNamespaceOf` finds a code's family. A family's name is also a reserved namespace, so no plugin can take it. `codeSourceOf` answers a `CodeSource` from where the code is defined, not from its shape: a bare code's entry in `Diagnostic.ts`, else its family's source, else `profile`.

`CoreChecks.markdown` (id `markdown`, source `markdown`) reports the family's codes. `internal/checks/markdown.ts` takes the
rules of `@effected/markdown-lint`, gives each the code of its first name a code can spell, and passes the kit only the rules
that are not `off` at the file, each with its settings. So a comment in a file cannot turn on a rule that is off, and a
level written among the settings is dropped.
`internal/checks/invisibleCharacters.ts` adds the family's last code, okfit's own rule `markdown/no-invisible-characters`, over
the kit's `UntrustedText.hazards`. It is the one code of the family with a default that is not `off`.

`CoreChecks.hardWrappedParagraph` (id and code `hard-wrapped-paragraph`, source `core.lint`, default `off`) is the other check with `documents: "all"`. `internal/checks/hardWrap.ts` walks the parsed document (`Facts.Markdown`) and plans the joins of each paragraph; it omits the paragraphs [something is known to tell apart](../decisions/fixes-on-diagnostics.md), parses the joined text, and gives a paragraph its fix only when that parse says the same there. Where it does not, the paragraph is omitted and the rest is parsed again. While its code is `off` in every file the check does not run, so nothing is parsed for it, and where it is `off` at one file no paragraph of that file is looked at.

`CoreChecks.citedConceptMissing` (id and code `cited-concept-missing`, source `core.lint`, default `off`) reads a concept and `Facts.LinkTargets`, as `broken-links` does. `internal/checks/citedConcepts.ts` holds [what counts as a cited id](../interfaces/okfit-config-schema.md#cited_concept_missing).

## The check contract and the split loader

`Check.ts` and `Facts.ts` are the contract a check is written against; core
declares it and the engine runs it, so core keeps no state and no opinion about
when a check reruns ([A check is declared in core as data with an Effect run,
and the engine reruns it by what it read](../decisions/engine-check-contract.md)).

- **A check is data.** `Check.make` takes an `id`, the `codes` it may emit (at least one, each a core code, a core-owned family's or a plugin's), a report `source`, a `scope` (`CheckScope`: `document`, `bundle` or `set`), a `status` (`CheckStatus`: `implemented`, `planned` or `{ unavailable: "<reason>" }`; the fourth value, `disabled-by-front-end`, is the engine's mark for a check a front end switched off, and no check may declare it), the facts it `reads` by name, the outside state it `requires` (`git`, `disk`; default none), a `kind` and a `run`. `run` receives the root, the file of a document-scope run and the read values, and returns an Effect of diagnostics; a memoized check's input is a `MemoizedInput` with no clock, an opaque one's an `OpaqueInput` that adds `now`. `kind` is `memoized` or `opaque`; an opaque check may declare a `RefreshPolicy` (`maxAge`, or a pure `check` over its own facts, the result's age and `now`, answering a boolean or `Check.refresh(reason)` / `Check.reuse(reason)`). `documents` is `"all"` for a document check that is true of any Markdown file, one outside every bundle included; without it a check is about bundles. `Check.make` throws on a check with no code, a code that is none of those three, the status `disabled-by-front-end`, an `unavailable` reason with no visible text, a memoized check that declares `refresh`, and a bundle- or set-scope check that reads a document-scope fact. The types limit a memoized check's requirements to `Digest` and `Path` plus the `GitFacts` and `DiskFacts` it declares in `requires`, so one that needs `FileSystem` or `Git` itself must be opaque, and a `run` that asks for git without declaring it does not compile; an opaque check that declares `requires`, or an unknown state, throws. `AnyCheck` types a registry.
- **Facts are keys.** `Facts.Document` (one document's `ParsedFile`, document scope), `Facts.LinkTargets`, `Facts.Bundle`, `Facts.TypeRules`, `Facts.Actors`, `Facts.ConfigFile`, `Facts.NonConcepts`, `Facts.Layout`, `Facts.DeclaredVersion` and `Facts.Walk` (bundle scope) and `Facts.Now` (set scope, the clock) are typed handles, and so are the three behind document shapes: `Facts.Outline` (a concept's headings with their ranges and counts) and `Facts.OutlineShape` (the same without them), document scope, and `Facts.Prose` (a concept's prose, document scope), `Facts.Style` (the selected writing style, bundle scope) and `Facts.Shapes` (every type's resolved shape), bundle scope. `Facts.UnknownLintKeys` (the lint keys that set nothing) and `Facts.OverrideSelectors` (what each override selects) are bundle scope and core's own. The engine resolves them all to values. `Facts.Markdown` (document scope) is a `MarkdownFile`, the text and the parse of any Markdown file the walk loads: a concept, an index, a log or none of these. `Facts.MarkdownSettings` (document scope, core's own) is a map of each Markdown rule's settings at one file, overrides applied. `Facts.Document` still holds a parse for a concept only. The config facts hold only their part of the config (the type rules, the actor lists, the config file's own keys, the non-concept list), so another key's change does not rerun a check. A document-scope check may read a fact of any scope. A plugin gets `ProfileFacts`, a frozen list of fifteen, and not `Facts`: a new fact is omitted from it on purpose ([The plugin contract](../interfaces/plugin-contract.md#the-checks)).
- **Outside state is a service.** `OutsideFacts.ts` declares `GitFacts` and
  `DiskFacts` (and their shapes, `EngineFactServices`, `OutsideState`) that the
  engine provides to a check that declares `requires`; core names them and holds
  no state. `DiskFacts` includes `lstat` and `confinedReal` beside the reads and
  glob matches a resource lint needs. `SecretFacts` answers the secrets found in a text; core knows no scanner.
- **Every lint is a check.** `CoreChecks` (`@internal`) holds a check for each lint core reports: `broken-links`, the per-document lints (the type rules, the verification and status lints, `actor-prefix-unknown`, the footnote lints, the supersession lints, `computation-missing`, `non-concept-unlisted`, `generated-missing`, `generated-at-future`, `stale`, and `shape`, one check for the six body `shape-*` codes, `shape-words` for the seventh, `style-avoid`, `style-sentence-length`, `style-paragraph-length` and `cited-concept-missing`), the bundle-level ones (`config-unknown-key`, `config-okf-version-stale`, `override-unmatched`, `scaffold-invalid`, `actor-email` in two halves, `missing-index`, `path-hidden-character`) and the two load-time ones, `load-walk` and `load-document`. The five `plugin-*` codes are lint codes about the config with no check of their own: the engine's set step reports them on the config file that declares the plugin. Each body is a `*Findings` function in `internal/checks/` that the check calls, and `LINT_CODE_ORDER` is the order the codes report in. Core exports no function that runs every lint; `Validate.conformance` is the conformance tier (conformance is not a check), `loadTimeLint` answers the load-time findings for a caller with a bundle in hand, and `isLintCode` is the one guard for a lint code. `Derive.layout(bundle)` builds the layout `missing-index` and `path-hidden-character` read.
- **`Bundle.load` is split.** `Bundle.read` does the walk, the link checks and
  one confined read per Markdown file and returns a `BundleRead` (the files, the
  walk's findings, and one `BundleReadEntry` per `.md` file: its text, or the
  finding of a refused read); `Bundle.readFile` is one such read. `Bundle.parseFile`
  turns one file's text into a `ParsedFile` (its findings and, for a concept, an
  index or a log, the document) synchronously and without the platform.
  `Bundle.assemble` is pure: it gathers a `BundleRead` and its parses into a
  `LoadedBundle` (parsing an entry that arrives with no parse, #658), in the order `Bundle.load` gave, and applies the current
  computation reading to every concept when the root index declares OKF 0.3
  (`ParsedFile` holds the legacy reading, since the root index is known only once
  every file is parsed). `Bundle.load` is these three in sequence, so a front end
  that keeps the parts in a graph gets the same bundle.
- **Per-document graph members.** `Graph.linkTargets(bundle)` is what every
  document's links resolve against (`LinkTargets`: the walked files, the concept
  ids, the version-gated root fallback and each concept's heading slugs) and
  `LinkTargets.equals` is true when no link could resolve or anchor differently,
  so a prose edit leaves two values equal. `Graph.documentEdges(concept, targets)`
  is the edges `Graph.fromBundle` holds from one concept, each a `DocumentLink`
  (a `GraphLink` with the kind of its target node).
