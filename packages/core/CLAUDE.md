# @okfit/core

The no-internal-deps base package. Owns OKF v0.3 frontmatter schemas (and reads v0.2 bundles), bundle
loading, the link graph, derivation (trust tier, staleness, index and log
rendering), and validation. Every other `@okfit/*` package depends on it.

## Rules

- No Node-only imports. Platform services (`FileSystem`, `Path`) come from
  the environment so the same code runs in a CLI, in tests with
  `@effected/memfs`, and in a GitHub Action. Time is an explicit `now`
  argument, never a `Clock` dependency (D-10).
- No opinions beyond the spec. Anything that says what a bundle *should*
  contain belongs in `@okfit/profiles` or a config file.
- Loading never fails on content. Bad files become diagnostics.

## Layout

```text
src/
  index.ts          -- public barrel; never exports from internal/
  Actor.ts (Actor, ActorPattern, Actor.matches/allowed/isPattern) Timestamp.ts Source.ts Generated.ts Verification.ts Status.ts (Status, DerivedStatus) AttestedComputation.ts
  Concept.ts (Concept, EntryPaths, Concept.entryPath: a kept entry's YAML path, Concept.isAbsent: the OKF 0.3 §11.2 rule 1 absent test)
  DiagnosticFix.ts (DiagnosticFix: title, edits, safe, group; `fits`, `ordered`, `applyAll`) MarkdownFixes.ts (the `markdown` group and the kit's way to compose it)
  ConceptId.ts Diagnostic.ts (`fix?`; isLintCode: the one lint-code guard; codeSourceOf: a code's report source, reached as `Profile.reportSource`) IndexDocument.ts LogDocument.ts Derive.ts
  Validate.ts (Validate.conformance, ValidationReport; LINT_CODE_ORDER: the code order of core's lint checks; loadTimeLint: the
    load-coded diagnostics at the severity asked for: what the engine's two load-time checks give, for a caller with a bundle.
    The lint tier is `CoreChecks`, run by the engine; there is no `Validate.lint`)
  Bundle.ts (Bundle.load is the split loader run in order: Bundle.read, Bundle.parseFile on each text, Bundle.assemble;
    Bundle.read: the walk, the link checks and one confined read per Markdown file, nothing parsed (BundleRead, BundleReadEntry);
    Bundle.readFile: one such read, for one file;
    Bundle.parseFile: one file's text to a ParsedFile, synchronous and platform-free;
    Bundle.assemble: a BundleRead and its parses to a LoadedBundle, pure, and applies the current computation reading when the root index declares 0.3;
    Bundle.parseDocument: the one parse every bundle file goes through; Bundle.inlineComputation: the computation under a stated reading, legacy or current)
  Graph.ts (Graph.fromBundle, Graph.resolve with an optional FallbackRule, Graph.replacement, LinkResolution;
    Graph.linkTargets and LinkTargets (with LinkTargets.equals): what every document's links resolve against; Graph.resolveIn: Graph.resolve over those targets, equal to it;
    Graph.documentEdges: one document's edges (DocumentLink: a GraphLink plus the target's kind) over those targets)
  ConfinedRead.ts (ConfinementError, readConfinedBytes, readConfinedPrefix (the first maxBytes of a file and its whole size, never holding more; okfit's own read, not the kit's `AtomicFile.readPrefix`, which has no `unresolvable` and no dev/ino compare), readConfinedString: open, confineReal, compare the open file's dev/ino with lstat of the real path, and on Linux require the open file's true path (`/proc/self/fd/<fd>`) under the root; a read is confined at the moment of reading (a file that changed under the read is `read-changed`, and a FIFO, a socket or a device is refused `not-regular` without being opened: `walk-unreadable` in a load), a write is the engine's, never core's: the kit's `AtomicFile.write` with `confineTo`; Bundle.load, sync, MCP use it)
  CoreCode.ts (the code families core owns: CORE_CODE_NAMESPACES (name and report source, in report order; a new family is appended),
    MarkdownCode (`markdown/<alias>`), coreNamespaceOf, CodeSource; a leaf over ProfileCode.ts, so Diagnostic.ts can import it)
  Check.ts (the check contract: Check.make validates codes, status, scope reads and refresh; Check.refresh and Check.reuse build a policy's answer;
    CheckScope, CheckStatus (`implemented`, `planned`, `{ unavailable: "<reason>" }` with a visible reason, and `disabled-by-front-end`, which only the engine gives), CheckReads, MemoizedInput (root, file, values: no clock) and OpaqueInput (adds `now`),
    RefreshPolicy, RefreshAnswer; AnyCheck for registries; a memoized check's `run` takes a MemoizedInput, so one that reads
    `input.now` does not compile: it reads `Facts.Now`)
  Facts.ts (FactKey and the Facts keys: handles a check reads, never values. Document / LinkTargets / Bundle; Now (set scope: the
    engine's clock); the narrow config projections TypeRules (without a type's `scaffold`: REC-8), Tags, Scaffolds, Actors, ConfigFile, NonConcepts (with TypeRule, TypeRules, TagRules, Scaffolds, ConfigFileFacts);
    Layout (BundleLayout, what missing-index reads; `Derive.layout(bundle)` builds it) and DeclaredVersion (the root index's okf_version);
    Walk (bundle scope: the walk's findings and the refused reads, what `load-walk` reads); ReferencedConcepts (bundle scope: each named reference that is a concept of a loaded bundle, as `ReferencedConcept`: bundle, id and body digest, never its text); Outline (document scope: a concept's `MarkdownOutline` with ranges and counts, a new value on
    every reparse), Prose (document scope: a concept's `DocumentProse`, lazy, a new value on every reparse) and OutlineShape (the same without ranges and counts, equal under `Equal.equals` through a prose edit); Markdown (document scope: a `MarkdownFile`, the text and the parse of any
    Markdown file the walk loads, concept or not, equal while the text is; `undefined` for a refused read); Shapes (bundle scope: `ResolvedShapes`, every type's resolved shape in
    one map, so a shape edit reruns a reader for every document; `TypeRules` carries no `shape`); UnknownLintKeys (bundle scope: the lint keys that set nothing, with their messages) and
    OverrideSelectors (bundle scope: each override's `files` and `kinds`, and the prefix from the bundle root to the project root); MarkdownSettings (document scope: each markdown rule's settings at the file, overrides applied, no level).
    `ProfileFacts` is the frozen list of the fifteen keys a profile's `register(api)` gets as `api.Facts`, the profile contract's own: a new key of `Facts` stays out of it on purpose, and Outline, OutlineShape, Prose, Style, Markdown, MarkdownSettings, Shapes, UnknownLintKeys and OverrideSelectors are not in it)
  Prose.ts (Prose.of: a concept's paragraphs and named sentences over the kit's `MarkdownProse`, built when first looked at and once; the text it skips and how it splits are in its TSDoc; Prose.wordsIn)
  Style.ts (`[styles.<name>]` and `[bundle] style`, a style's name or `<plugin>/<style>`: the schema, and Style.resolve, levels, guidance, unknown and the two pure checkers. Core declares no style)
  OutsideFacts.ts (GitFacts, DiskFacts: the outside-state services a check declares with `requires: ["git" | "disk"]`; a memoized
    check whose `run` needs one without declaring it does not compile; EngineFactServices = Digest | Path | GitFacts | DiskFacts)
  CoreChecks.ts (@internal; the per-document checks, one memoized document-scope check per lint code (id = code), and the bundle-scope ones: CoreChecks.brokenLinks,
    unknownType, requiredKeyMissing, fieldValueUnknown, requireVerifiedUnmet (read `Facts.TypeRules`), verifiedBeforeChange, statusMissing,
    actorPrefixUnknown, footnoteSourceUnknown, footnoteUndefined, supersededByOrphan (no fact beside the document), generatedMissing,
    verifiedActorUnknown (`Actors`), generatedAtFuture, stale (`Now`), supersededByUnresolved (`SupersededByTarget`: how the document's own `superseded_by` resolves, `Graph.supersededBy`, so a heading or an unrelated file does not rerun it),
    computationMissing (`DeclaredVersion`: the bundle's OKF reading words the message), nonConceptUnlisted (a document that is not a concept:
    its own load findings and `NonConcepts`) and actorEmailDocument (id `actor-email-document`, the concept half of `actor-email`). After `stale`: shape (the six implemented `shape-*` codes over one concept: reads
    `Facts.Document`, `Facts.Outline` and `Facts.Shapes` and takes its own type's shape; internal/checks/shape.ts holds the codes, internal/shapeMessages.ts the messages), markdown (id `markdown`, source `markdown`: one check for every
    `markdown/<alias>` code over `Facts.Markdown` and `Facts.MarkdownSettings`; internal/checks/markdown.ts maps the rules of `@effected/markdown-lint` to codes and its findings to ranges; internal/checks/invisibleCharacters.ts is okfit's own rule, `markdown/no-invisible-characters`, the last code and the one with a `warn` default) and shapeWords (id `shape-words`, the code
    `shape-section-words`: reads what `shape` reads and `Facts.Prose`, which it looks at only for a section with a `min_words`), styleAvoid and styleSentenceLength (ids and codes `style-avoid` and `style-sentence-length`, default `off`; `Facts.Style` and `Facts.Prose`, the prose looked at only when the style has the rule), hardWrappedParagraph (id and code `hard-wrapped-paragraph`, default `off`, `documents: "all"` over `Facts.Markdown`; internal/checks/hardWrap.ts finds the paragraphs and gives a fix only where the joined text parses to the same document and none of the lines, comments and elements it lists tells the lines apart: when in doubt, no fix), citedConceptMissing (id and code `cited-concept-missing`, default `off`; `Facts.LinkTargets`; internal/checks/citedConcepts.ts: a code span that is exactly a concept id with no file) and suppressions (`suppression-unused` and `suppression-invalid` over
    `Facts.Suppressions`; its run answers nothing, the engine's runner gives both codes with `Suppressions.apply`). The bundle-scope checks:
    configUnknownKey (`ConfigFile`, `UnknownLintKeys`; `unknownConfigKeys` in internal/checks/config.ts gives the same messages for a whole config, for the engine's config with no bundle),
    overrideUnmatched (`OverrideSelectors`, `Layout`; internal/checks/overrides.ts), configOkfVersionStale (`ConfigFile`, `DeclaredVersion`), actorEmailConfig (id `actor-email-config`, the config half of
    `actor-email`; `Actors`), missingIndex (`Layout`), pathHiddenCharacter (`Layout`; internal/checks/hiddenPaths.ts: one finding per file or directory name `unsafePathProblem` refuses, about no file, the character written as a marker; `hiddenPathMessages`, `@public`, the messages of one path, by which a run over named files keeps its own), loadWalk (id `load-walk`: `walk-unreadable`, `symlink-escape`, `read-changed`; `Walk`) and, document scope,
    loadDocument (id `load-document`: the lint-coded findings of one file's parse, `family-invalid` ... `entry-ignored`; `Document`). The conformance-coded
    load findings are no check's (the conformance tier stays `Validate.conformance`). Each check calls a `*Findings` function
    from internal/checks/*.ts, the one body of its lint (brokenLinks, typeRules, verification, actors, computation, footnotes, supersession, nonConcept, config, overrides, missingIndex, hiddenPaths,
    load (LOAD_WALK_CODES, LOAD_DOCUMENT_CODES, `loadFindings`: what `loadTimeLint` and the two load checks share);
    located.ts: `Located`, `atPath`); no lint runs outside a check)
  OkfVersion.ts (OkfVersion.parse/compare/declared/legacyFallbacks: the one declared-version gate)
  GeneratedAtFuture.ts (GENERATED_AT_TOLERANCE and its text GENERATED_AT_TOLERANCE_TEXT, generatedAtIsFuture, verificationBlockingRestamp)
  OkfitConfig.ts    -- spec 4.2 struct, DEFAULTS, merge, scopedSeverityFor, severityFor, scopedMarkdownSettings, read, OkfitConfigFile tag
                       (`[overrides.<id>]` is `files`, `kinds`, `lint`, `markdown.rules`; `[markdown.rules.<id>]` is an open record `CoreChecks.markdown` hands to the kit. ONE severity resolution: `scopedSeverityFor(config, code, declared?)`
                       gives the base severity and the overrides that set the code, in id order by code unit; `severityFor(config, code, declared?, at?)` is that value read at a file, the base with none)
                       (the wire keeps a stray scalar under `[lint]` out of the config and names it `lint.<key>` in `OkfitConfig.unknownPaths`, a decode-only record keyed by dotted path (so the merge unions layers) that the encoder never writes back and the published schema omits; the `config-unknown-key`
                       check reports it after the top-level unknown keys. ONE walker, `unknownPathsOf(raw)` (internal/unknownPaths.ts, not in the barrel; the wire calls it once; `unknownPathSource(key)`, `@internal` in the barrel, is the inverse of a record key's quoting, so the engine's local overlay attributes each key to a file): a later family adds its walker to `WALKERS`, never a second channel; `markdownStrays` and `overrideStrays` name what `[markdown]` and `[overrides.<id>]` do not read (an override's stray scalar under `lint` included); `shapeStrays` names a misspelt key of a shape table or of one of its sections, `types.<Name>.shape.sections.<id>.<key>`, against the schema's own fields; a key that is no plain word is quoted in its path, `lint."a.b"`)
                       (`bundle.profile` is a name or a table, `{ path }` or `{ package }`: a profile outside the built-ins, resolved and loaded by the engine; core only decodes it, guards its strings (`nameIsVisible`) and names a stray key in `OkfitConfig.unknownPaths` through the `profileStrays` walker; `profile_unloadable`, `profile_contract_unsupported` and `profile_code_skipped` are the `[lint]` keys of the engine's findings about it, as `plugin_unloadable`, `plugin_contract_unsupported` and `plugin_not_loaded` are of those about a declared plugin, never a profile's to default; `[profiles] allow_code` and `[checkouts.<name>] trusted` are plain booleans core only decodes, the engine decides what they mean, and a stray key under `[profiles]` is named by the `profilesStrays` walker and its `config-unknown-key` message says the switch was not applied; a stray key under `[checkouts.<name>]` by `checkoutStrays`, against `CHECKOUT_KEYS`, which a test holds to the published schema's keys)
                       (a `[types.<Name>.scaffold]` table: ScaffoldDeclaration, ScaffoldOption; a plain optional field, read as `declaration.scaffold`. The key is not `constructor`
                       because a property of that name is `Object` on every plain object. A `<namespace>/<name>` profile code resolves as `[lint.<namespace>]`, else the manifest default, else error; a `markdown/<alias>` code as its key, else `[lint.markdown] default`, else `off` (`warn` for `markdown/no-invisible-characters`))
                       (`merge` is a plain deep merge except for a type's `shape`, which internal/shapeMerge.ts merges: `false` switches the shape off and a table after `false` starts from nothing. It marks that table with a
                       non-enumerable symbol, so the rule holds when the project and local files merge before the profile does; a copy, a decode or an encode drops the mark)
  LintTable.ts      -- LintLevel, LintTable (core's `[lint]` keys), LintConfig (those plus the `[lint.<namespace>]` sub-tables: a `StructWithAdditional` from `@effected/schemastore`, so the
                       published JSON Schema is `properties` + `additionalProperties: <a namespace table>` and flags a misspelt core key, and a stray scalar under `[lint]` fails a manifest
                       while the config wire still drops it), lintKeyFor, lintNamespaceTable, lintLevelIn (an own-key read of a namespace table), FamilyLintTable (the schema of `[lint.markdown]`, a
                       family core owns: rule keys and `default`)
  MarkdownSettings.ts -- MarkdownSettings (a map by rule name), ScopedMarkdownSettings, `markdownSettingsAt` (the matching overrides merged in id order with `ConfigMerge.deep`)
  CustomMarkdownRules.ts -- `readCustomMarkdownRules` (the kit `LintRule`s a project's own module exports, or why the module is refused; a taken name refuses it whole) and `customMarkdownCheck` (the check that runs one module's rules, each alone, so one that throws is one finding). It loads no module: the engine does
  FileScope.ts      -- FileKind (`concept`, `index`, `log`, `bundle-file`, and `file` for a Markdown file outside every bundle), FileSelector and `selectsFile` (its globs compiled once per array), ScopedSeverity, `severityAt` (the last override that selects the file
                       wins), `severitiesOf` (every severity a code can take). Paths are relative to the project root of the config; the caller makes them so
  FamilyConfig.ts   -- which lint keys set nothing: unknownLintKeys (one `[lint]`-shaped table) and unknownFamilyKeys (`[lint]`, then each override's `lint`); the caller passes the profile (LintProfile) and the declared plugins (KnownPlugin: one that did not load has no `codes`, and nothing under its name is called unknown). A module of
                       its own because CoreCode.ts reaches LintTable.ts through ProfileCode.ts, so LintTable.ts cannot ask which families core owns
  Scaffold.ts       -- Scaffold.of (declared scaffold over the derived one; a `Result`: the merged pieces are checked, so `options = { title }` with no `frontmatter` fails with `ScaffoldOptionUnknown`
                       naming `description` when the definition is built), Scaffold.render (pure: `{ file, text, pending }` or a typed ScaffoldError; time and actor are arguments; `pending` lists
                       the required keys the concept lacks), Scaffold.slug (the derived body is the title and the heading of each section the type's shape requires); ScaffoldDefinition (with `required`, the type's required keys), the five Scaffold* errors. Placeholders are `{option}`,
                       `{slug}` (of `title`), `{{` for a literal `{`; a `}` has no escape, so `{{title}}` is `{title}}`. A required field marked `list = true` in `[types.<Name>.fields]` takes no derived
                       option (and `tags`, `sources`, `verified`, `parameters` never do). Refused in a value, a frontmatter literal, a body or a file: control characters, bidi embeddings, overrides and isolates, the zero-width space, the word joiner and invisible operators, the soft hyphen, the BOM, blank fillers, TAG characters
                       (`internal/unsafeText.ts`, separate from the config path check); allowed in a value, a literal and a body (Persian, Indic and emoji text need them) but refused in the expanded file path: ZWNJ, ZWJ, LRM, RLM, ALM,
                       variation selectors and private use (`unsafePathProblem`); in a file: an absolute path, a backslash, a drive, an empty segment, a segment starting with a dot (`.`, `..`, `.git`, a hidden name), a segment ending in a space or dot or holding `:`, a segment over 255 UTF-8 bytes (`segment-too-long`), a Windows device name,
                       and `index.md` or `log.md` in any letter case. Error messages echo text through `shown` (the kit's `UntrustedText.line`, markers for hidden characters). The frontmatter is built on a null-prototype object
  Profile.ts        -- the public profile contract (`okf/interfaces/profile-contract.md`; why: `okf/decisions/profile-contract.md`), one frozen object `Profile` (the standalone names are types and schemas only): `Profile.decodeManifest(parsedToml)` is the one way to
                       decode `okfit-profile.toml`: strict (an unknown key is a problem), a `Result` of the manifest or a list of `ManifestProblem` (`path`, `message`), lint keys that set nothing through
                       `unknownFamilyKeys`, and an override held to `PROFILE_MAY_DEFAULT` and to having `files` or `kinds`; `Profile.Manifest` / `ProfileManifest` the schema and its type (tables: `[profile]`, `[concepts]`, `[bundle] non_concepts` only, `[types]`, `[tags]`, `[lint]`, `[markdown.rules]`, `[overrides]`,
                       `[codes]`, `[checks]`, `[[docs_presets]]`, `[layout]`); `Profile.Header` / `ProfileHeader` the `[profile]` table alone, to read `contract` of a manifest whose body does not decode;
                       `Profile.CONTRACT` and `Profile.supports`; every profile code is namespaced (`<namespace>/<name>`), with no bare alias: the five codes `software-project` once had bare are
                       `software-project/publication-drift` and the like, set in `[lint.software-project]`, and a config that still sets `[lint] publication_drift` or `publication_orphan` gets `config-unknown-key` naming the new home;
                       `Profile.qualify`, `resolveCodes`, `reportSource`, `isProfileCode`, `isNamespacedName`, `NAMESPACE_PATTERN`, `LOCAL_NAME_PATTERN`;
                       `ProfileApi` (what `register(api)` receives: contract, Check, Facts (`ProfileFacts`, not every fact), Diagnostic, DiagnosticRange, Effect, Path, Digest), `ProfileModule`, `ProfileRegister`.
                       Reserved names (REC-1, REC-2; one list in ProfileCode.ts, `Profile.isReservedNamespace`, compared case-insensitively): a namespace may not be `none`, a core `[lint]` key with no underscore
                       (derived from `LintTable`, today `stale`) or one of `core`, `okf`, `okfit`, `markdown`, `markdownlint`, `shape`, `style`, `security`, `profile`, `migrate`, and a reserved namespace is never a
                       `ProfileCode` (`markdown/x` is not one: `isNamespacedName` refuses it, so `DiagnosticCode` has no overlap with the `markdown/<alias>` family in CoreCode.ts); `default` is a reserved local name in
                       every namespace (no `[codes]` or `[checks]` key, no `<ns>/default` code) because `[lint.<ns>] default` is a group key. A code or check name may not be an `Object.prototype` member; a check's codes are declared codes or core
                       lint codes, never conformance codes. ProfileCode.ts is the leaf `Diagnostic.ts` imports (`ProfileCode`); it imports `LintTable` for the reserved-key derivation.
  Plugin.ts         -- the plugin contract, which replaces the profile contract (Profile.ts and ProfileCode.ts stay until nothing reads them): `PluginDefinition` (what a plugin's module exports, with its `ProfileDefinition`s),
                       `Plugin.decode(value, { builtin }?)`: strict and total, every problem at once with its key path (`PluginProblem`: `kind` is `contract-unsupported` for a definition of another contract, then the only problem); it calls nothing the plugin gives.
                       A rule across tables reads the raw value (`tableProblems`), because a schema's own check of a table is silent while a value in it is wrong. Only `{ builtin: true }` admits the name `okfit`. `PluginApi` is the one definition of what a plugin's
                       `checks` and a profile's `register` receive (`ProfileApi` is its alias), frozen: nine members, fifteen facts. The schemas a manifest shares (codes, layout, docs presets, the lint a profile may set) live here and Profile.ts imports them
  PluginTable.ts    -- `[plugins.<name>]`: `PluginDeclaration` (exactly one of `package` and `path`; `version` is exact, `registry` holds no credentials) and the plugin name's shape. `OkfitConfig.merge` takes a declaration whole from the later layer; the `pluginStrays` walker names a key it does not read.
                       Core only decodes it and `load_plugins`: the engine decides what they mean
  LintTable.ts also holds `PROFILE_MAY_DEFAULT` (`@public`): every `[lint]` key classified, `true` for a core code about a bundle's content a profile manifest may default,
                       `false` for a trust, provenance, confinement or config code; `Profile.Manifest` refuses a `[lint]` key set to a level that is `false`, naming the code; a new key must be classified or core does not compile and `profileLintDefaults` fails
                       internal/hiddenNames.ts: `keysAreVisible`, `namesAreVisible`, `nameIsVisible`, `hiddenIssue`: the one guard for a hidden character in a name or key position of the config (`concepts.required`, `[lint]` namespaces and keys and `bundle.profile` by the path rule, required-tag names and a shape's headings and aliases by the text rule), shown (`shown`) never echoed.
                       A type name, a tag name, a field key and an allowed value are NOT guarded: `packages/mcp/__test__/hostileNames.test.ts` (#581) declares hostile ones in a mounted bundle on purpose, and every front end cleans a name it shows
  Suppressions.ts   -- Suppression, SuppressionTarget, SuppressionRules, SuppressionIssue, Suppressions: the `okfit-disable*` comments of a document (`of`; `mayHold`
                       is the cheap test of a text), whether a comment can cover a code (`canCover`), and `apply`: the findings they cover and what is wrong with them (indexed, near linear)
  Shape.ts          -- document shapes: `Shape.Declaration` (the schema of `[types.<Name>.shape]`: a table of sections keyed by id plus `order`, `lead`, `extra_sections`, or `false`),
                       and the pure comparison: `Shape.resolve(type, declaration)` (defaults and slugs; never fails, notes what it sets aside), `Shape.compare(shape, outline)`
                       (findings with codes and ranges from a `MarkdownOutline`), `Shape.message(shape, finding)` (the text the check reports for a finding), `Shape.insertion` and `Shape.fix` (the edit for a missing section, placed by `order`; a refusal keeps the kit's reason).
                       A `heading` or alias with a hidden character or a line break is refused at decode, by the text rule. `CoreChecks.shape` raises the codes
  internal/         -- engine: position, fence, yamlPathSpan (YAML path to file span, shared by frontmatter.ts and Diagnostic.ts), frontmatter, reserved, links, templates;
                       walk.ts is a thin adapter over @effected/walker's descend (record mode for
                       unreadable directories and the `links` it passes over), not a hand-rolled recursive walker.
                       linkScan.ts turns the walker's `links` (directory links not entered, dangling links) into symlink-escape findings; a link to a special file (walker kind `special`) stays silent, as it was before walker 0.32 reported it: a directory link is decided by confineReal on its real path; pruned names are silent for file links and directory links alike (a pruned file link is dropped by Bundle.load, never read), hidden ones only with includeHidden
```

Tests live in `__test__/`, never in `src/`; `@effect/vitest` (`it.effect`, `assert`), never `expect`; `@effected/memfs` plus `Path.layer` for the filesystem. Fixtures under `__test__/fixtures/`, helpers under `__test__/utils/`.

## Config rules

- `OkfitConfig` is a `Schema.Struct`; every key `optionalKey` except `extensions`. Unknown top-level TOML keys go to `extensions` (a warning, never an error); config only tightens the spec.
- `merge` is pure and never mutates; arrays replace wholesale. Core owns the config JSON Schema whole: `okfitConfigDocumentFields` (the annotated struct `lib/configs/schemastore.config.ts` projects into the published document via `pnpm schema:build` / `schema:check`), `CONFIG_SCHEMA_VERSION` (its `major.minor` label — additive optional key = minor, removed/retyped key = major), `okfitConfigSchemaHost` (the hosted `$id`, whose `versions` derive from that label), and `SCHEMA_DIRECTIVE` (the `#:schema` line a config file opens with). Core also exports the `OkfitConfigFile` tag. Discovery, XDG, the layer, and `init` — which writes the directive — belong to the engine (`okf/decisions/comparable-version.md`).
- `Derive.trustTier` counts only current verification events (OKF 0.3 §5.3: `at` >= `generated.at` by instant, or `generated`/`generated.at` absent), for every bundle. `Derive.isCurrent(concept, at)` and `Derive.currentVerifications(concept)` expose the rule; earlier events stay in the file as history.
- `Derive.renderLog(groups, options?)` assembles a whole `log.md` from dated groups (`# <title>\n\n` plus each group's own `renderLogEntry`, joined by one blank line; default title `"Log"`). `init` and the forthcoming `sync` CLI command both call it instead of hand-assembling the join.
- `[bundle] non_concepts` (globs, no default in core) and the lint `non-concept-unlisted` (default `warn`, silent without the key) are the mechanism for OKF 0.3 §3.2 non-concept Markdown; which names are allowed is the profile's opinion. The lint reads the `frontmatter-missing` / `type-missing` load diagnostics and leaves them unchanged.
