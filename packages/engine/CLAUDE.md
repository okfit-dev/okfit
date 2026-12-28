# @okfit/engine

The okfit engine: the platform layer, config discovery, and the
validate/verify/sync/init/context programs shared by `@okfit/cli` and
`@okfit/mcp`, plus the JSON envelope contracts both front ends render.
Neither front end duplicates this logic; `@okfit/cli` renders it as a
human/JSON CLI, `@okfit/mcp` serves it as MCP tools, and `@okfit/mcp`
depends on this package directly rather than on `@okfit/cli` -- see
`okf/decisions/engine-front-end-split.md` for why.
The bundle set, the local config overlay, access and named references live in
`src/config/`, `src/validate/` and `src/graph/`; see
`okf/roadmaps/multi-bundle-sets.md` and `okf/modules/engine.md`.

## Layout

```text
src/
  platform.ts           -- OKFIT_APP_NAMESPACE, OkfitPlatform: the one XDG/Node
                            platform layer both front ends provide
  regularFiles.ts       -- refuseSpecialFiles (`@internal`): the Node file system with every read of a FIFO, a socket or a device
                            refused by a non-blocking open and the open file's own type; `OkfitPlatform` serves it, so a
                            read anywhere (the kit's included) cannot hang. The one file under `src/` that opens with `node:fs/promises`
  errors.ts              -- ConfigPathNotFoundError, InitOverwriteError, ConfigMalformedError,
                             VerifyConceptNotFoundError, VerifyUnsupportedFrontmatterError, VerifyStatusUnknownError,
                             VerifyNotCurrentError (exit 64: a verification dated before generated.at, OKF 0.3 5.3, R33),
                             VerifySelectionError (exit 64; reasons `at-future`: an `--at` more than 5 minutes later than now,
                             `at-malformed`: an `--at` that is not a timestamp, and `status-needs-one-concept`:
                             `--stable`/`--draft` with targets that resolve to more than one concept),
                             DocumentPathError, QueryUnknownVocabularyError, QueryConceptNotFoundError,
                             QuerySelectionError, TargetResolutionError, MoveError, MoveWriteError (exit 3), NewError
  config/
    anchor.ts             -- resolveProjectRoot, resolveBundleRoot (pure)
    issues.ts             -- describeConfigCause (internal): a ConfigValidationError reads `<key>: <reason>` (D8),
                              so ConfigMalformedError.message names the failing key; effect/SchemaIssue only
    layer.ts              -- buildConfigLayer, provideConfig (the K-1 stat-before-layer); machineConfigPaths, the user and system files
    overlay.ts            -- readLocalOverlay (internal): `ConfigFile.readAll([local, project])` over the kit's `MergeStrategy.overlay`
                              merges the raw tables and decodes the merged document once; returns the local file's own decoded
                              content (partial entries allowed): `ConfigMerge.contributionOf` over the sources' documents, whose
                              `sourcePath` maps `extensions.<k>` to `<k>` and each `unknownPaths` key (through core's `unknownPathSource`) to the raw path it names
    choose.ts              -- chooseBundle, BundleChoice (pure): the one bundle a call acts on (`name` exactly, else the own bundle
                              when `preferOwn`, else the only present one), or why none can be chosen (Unknown, NotPresent,
                              Ambiguous, None); the MCP server maps it to refusals as data
    scaffolds.ts           -- scaffoldsOf: each type's `Scaffold.of` Result over a merged config (configFacts' `Scaffolds` and `describeProfile` share it; `describeProfile` resolves each type's `shape` too)
    prose.ts               -- ProfileProse, isProfileProse (`@public`), profileProseOf, NO_PROFILE_PROSE: which strings of a resolved config a profile
                              wrote and the file did not override (type and tag descriptions, guidance, field and value descriptions, by path); `mergeWithProfile` returns it,
                              `ResolvedProjectConfig` and `BundleEntry` carry it as `profileProse`, and a front end cleans those strings as another author's text even in the
                              project's own bundle (MCP `describe_vocabulary`, the LSP hover; the CLI cleans every string)
    resolve.ts             -- resolveProjectConfig, DEFAULT_PROFILE_NAME (a profile name resolves through `ProfileResolver`, so
                              `ResolvedProjectConfig.profile` is `Option<LoadedProfile>` and every caller's R carries it)
                              (and mergeWithProfile, `@internal`: resolves the profile and merges through severityLayers.ts, shared with set.ts; resolveProjectConfig
                              is `readProjectConfigFile`, then `readLocalConfigFile` when `projectFilePathOf` names a file and
                              `noLocal` is not set (with `noLocal`, `readWithheldLocalFile`), then `resolveProjectConfigFrom`, which reads no config file but asks where the config sits; all `@internal`)
    severityLayers.ts      -- mergeConfig (`@internal`, pure): the one merge of a config, DEFAULTS < the composition's `config` (types and tags taken from plugins, then the profile) < layers < file; mergeResolvedConfig
                              (`@public`): the same under the layers in force, for `mergeWithProfile` and `okfit init`. Do not merge a profile
                              under a file anywhere else. SeverityLayer / SeverityLayers (`@internal` Context.Reference, by default the writing style's layer alone): a
                              layer sets levels for the codes it lists, above the profile's `[lint]` and below the project's; only a test puts
                              others in place, and a test pins that no front end names it
    owner.ts               -- ProcessOwner (`@public` Context.Reference: the uid a front end provides from `process.getuid?.()`; the engine reads no
                              `process`; the default is "not known", which holds all profile code), processOwnerOf (`@public`: the value a front end
                              provides, asking explicitly for the working directory's owner only when the platform has no uid), HostRestriction (`@public`: a host that holds all profile code, e.g. an editor in restricted mode, gives
                              a `reason()` read at each resolution), ownerOf / expectedOwner (`@internal`; the working directory's owner stands in only when `workingDirectory` was asked for)
    services.ts            -- ConfigServices, configServicesLayer (`@public`): every service config resolution needs, `PluginResolver` among them, on the live platform, under one
                              profile-code gate; the three front ends run on it (`packages/plugin/__test__/frontEndServices.test.ts` holds them to it)
    workingRepository.ts   -- judgeWorkingRepository (`@internal`): whether the project's config files lie inside the git repository that holds the
                              working directory (root = the nearest `.git` entry found by `Walker.ascendToMarker`, never by running git), or in the
                              working directory itself when none does, and whether that `.git` (or the directory) and each config file are owned by the current user; real paths; fails closed. `resolveProjectConfigFrom` takes
                              it into `ResolvedProjectConfig.codeHold`, and `codeFor` holds all profile code of such a config as `untrusted`. nestedRepositoryOf (`@internal`):
                              the repository a bundle lies in when it is not the working one, which `set.ts` holds as `untrusted`
    enclosing.ts           -- enclosingCheckout, EnclosingCheckout: the declared checkout a project root lies inside, looked for in the
                              config of each directory above it, nearest first; never fails (the CLI prints it)
    ceiling.ts             -- ceilingWalk (`@internal`), BundleCeiling, CeilingScope, CeilingHeld: which `okfit.toml` at or above a
                              directory makes it read-only for a project (up to the repository or checkout boundary, by real path);
                              `set.ts` asks it of each bundle, `access.ts`'s `heldFiles`/`guardFiles`/`assertFilesWritable` of the files a writer is about to write
    identity.ts            -- diskIdentity (`@internal`): a path's device and inode, so two spellings of one directory compare equal
    absence.ts             -- absenceOf (`@public`): why a bundle is not mounted, in words, for every front end
    projectBundle.ts       -- repositoryConfig, repositoryBundle, PROJECT_CONFIG_LIST (`@internal`): the bundle a mounted code repository has at home, from
                              its project config (`.okfit.toml`, `okfit.toml`, `.config/okfit.toml`); `set.ts` places it, read-only, with `repositoryBundle`, whichever table names it (`belongsToCodeRepository`: its state is not the project's)
    readConfigFile.ts      -- readRegular, isNotFound (`@internal`), readConfigFile, ConfigReader, ConfigRead (`@internal`): one governing `okfit.toml`, read and decoded
    set.ts                 -- resolveBundleSet (`resolveBundleSetWith(resolved, readConfigFile)`; `@internal` `ConfigReader`/`ConfigRead`
                              answer for every config file of the set), selectBundles, describesOwnBundle (pure: does the config, local overlay
                              included, describe a `[bundle]` bundle of its own; the language server gates on it), ownNameFromDirectory (public: the own
                              bundle's name when `[bundle] name` is unset, its directory's base name cleaned; `okfit init` names its refusals by it), BundleSet/BundleEntry/CheckoutEntry/ReferenceRoot,
                              BundleSetConfigError, UnknownBundleError: one resolved config as the bundles and checkouts it
                              describes, each bundle with its own governing okfit.toml (profile, lint, references), project
                              root, access and state (`ceiling` when its own okfit.toml makes it read-only for a consumer; `ceilingOver` asks that of a directory `okfit init` writes); asks `Git` for the origin remote (never an error). A config with no bundle of its own has no
                              bundle run, so `unknownKeyIssues` puts its `config-unknown-key` findings in `BundleSet.issues`, on the project or the local file
  plugins/                  -- the plugins a config declares under `[plugins]`; profiles/ takes its shared parts from here, never the other way
    load.ts                 -- loadPlugin (the one loader, for a built-in too: `Plugin.decode`, the declared name, then `checks(okfit)` once and a judgement of okfit's
                                own copies of what it returns), LoadedPlugin (deep-frozen), PluginSource, PluginOrigin, PluginRejected; also freshApi, snapshotChecks, freezeDeep, which
                                `loadProfile` shares. There is no `[checks]` to match, so scope (`document` or `bundle`: the runner runs no other), kind, `run`, `reads` (only `ProfileFacts`) and `requires` are judged here and `Check.make` is asked again
    resolver.ts             -- PluginResolver (Context.Service, `layer`): `resolve(name, declaration, scope)`, total, is `Loaded` (`retained`: the last good plugin and why the text now
                                in the file is not it) or `Refused` (`plugin-unloadable`, `plugin-contract-unsupported`, `plugin-not-loaded`), each one cleaned line. Declaring a plugin is trusting it:
                                `scope.run` is the only gate, and when it is false nothing is read. A package's module is what `PackageExports.resolveResult` (Node's algorithm) gives for `.`. The digest covers the entry module alone
    compose.ts              -- compose (`@internal`, pure): the profile, the `[plugins]` declarations and what the resolver answered, put together as one `Composition` (`@public`: the `config` merged
                                under the file, the `checks`, the `codes` by namespace, every DeclaredPlugin with its origin, version, state and refusal) and the problems of the config. `mergeWithProfile` calls it;
                                the merge, the runner, `describeChecks`, `[lint]` key checks and the front ends read the composition, through `compositionOf` when a caller may have a profile alone. Put a rule about plugins here, never in set.ts or runner.ts
    gate.ts                 -- pluginRun (`@public`, pure): the one place that says whether the plugins of a config may run, and why not (`PluginScope.run` and `because`); pluginScopeFor (`@internal`, pure): a mounted bundle's plugin the project declares too (same name, package, version) is the project's copy
    moduleFile.ts           -- the module file of a plugin, a profile or a set of markdown rules: resolveModule / locateModule (confined, an ES module, no TypeScript in node_modules), readText (bounded),
                                importChecked (`ModuleImport.versioned` in the budget and the 5 seconds, read again after the import), cleaned, textOf, LoadStop, MAX_MODULE_BYTES, MODULE_IMPORT_TIMEOUT, MODULE_IMPORT_LIMIT, IMPORTED_MODULE_LIMIT
    packages.ts             -- findPackage: the nearest `node_modules/<name>` from the project root up to, never past, the repository root
    loadCache.ts            -- makeLoadCache: one outcome per (real path, revision, variant), the current revision only, one load for callers that ask at once
    pnpmStore.ts            -- inGlobalVirtualStore (`@internal`): whether pnpm's own record (`node_modules/.modules.yaml`) puts a package that resolves
                                outside the repository in the global virtual store, so the refusal names that and the setting that turns it off
  profiles/
    load.ts                 -- loadProfile (the one loader, `okf/interfaces/profile-contract.md`: the manifest's `[profile] contract` is read first, then `Profile.decodeManifest`,
                                then, for a profile with code, `register(api)` and a match of the checks it returns to `[checks]`: any
                                difference refuses the profile whole with ProfileRejected, reasons `contract-unsupported`,
                                `manifest-invalid`, `code-failed`, `checks-mismatch`), LoadedProfile (name, origin, the decoded
                                manifest, `config`: its definition tables as a partial OkfitConfig, `checks`: a constant list, `code`),
                                ProfileSource, ProfileOrigin, ProfileCodeState
    resolver.ts             -- ProfileResolver (Context.Service; `layer({ builtins })`, bound once at a composition root: a layer
                                memoizes by reference), BuiltinProfile, ProfileResolverShape: `resolve(name)` is `Option<LoadedProfile>`
                                (`None` for `none` and any name no built-in has; the caller words the warning), one value per name
                                (core `Cache`: loaded once for the layer's life, concurrent gets share the load), `checkIds` (every
                                check any built-in adds, for `unknownDisabled`), `names` (the built-ins' names, in the order the front end
                                listed them: what `okfit init` offers). A built-in that does not load is a defect of the front end that
                                listed it. The engine names no profile of its own and imports neither `@okfit/profiles/software-project` nor
                                `@okfit/profiles/builtin` (`boundaries.test.ts`): the front ends hand it `BUILTIN_PROFILES`
                                A module that returns anything but `{ checks: [...] }` of checks with string ids and codes is `code-failed` (never a
                                defect), a registered check is matched on status (`implemented`) and source (`profile`) too, codes and requires compare
                                as sets. The thrown text is one plain line (`plainLine`), total over a value with no text form
    external.ts             -- readProfile / loadTexts (internal; reads the module again after its import, `changed-while-loading`), MAX_MANIFEST_BYTES, MAX_MODULE_BYTES, PROFILE_IMPORT_TIMEOUT, MANIFEST_FILE, ProfileSpec,
                                ProfileScope, ProfileRefusal, ExternalOutcome: a profile a `[bundle.profile]` table names, by `path` or `package`. Locates it
                                (a path relative to the project root; a package under `node_modules` from the project root up to, never past, the
                                repository root, its `package.json` `okfit.profile` naming the manifest), reads manifest, `package.json` and entry module
                                confined by real path (`confineReal`, `readConfinedPrefix`) under size bounds, takes a sha256 revision over the manifest
                                and module text, and imports the module with the kit's `ModuleImport.versioned` (the version is the digest of the module text) bounded by `PROFILE_IMPORT_TIMEOUT` and, per module real path, by `PROFILE_IMPORT_LIMIT` (64 distinct versions per process, a failed import included, and `IMPORTED_MODULE_LIMIT` (256) modules; past it, no import: last good or a `profile-unloadable` that asks for a restart), only when
                                `scope.code` is `run`. Total: every refusal is a `ProfileRefusal` (`profile-unloadable`, `profile-contract-unsupported`)
                                with one cleaned line that names no absolute path, never a failure or defect. `ProfileResolver.resolveExternal` keeps one
                                deep-frozen result per (manifest real path, code state), holding only the current revision (plugins/loadCache.ts); `mergeWithProfile` returns the refusals as
                                `profileFindings`, which `set.ts` turns into findings on the config file. `ProfileSources`/`ProfileSourceNote` (`@public`: the real manifest and module paths and the digest a load was read from) ride on `ExternalOutcome`, `ResolvedProjectConfig.profileSources` and `BundleEntry.profileSources`; the resolver keeps a last good load per (manifest real path, code state), bounded, for a content refusal only, and confines its module again before it serves it (`retain`); `engine/folders.ts` lists the files as sources of role `profile` and `resolveFolder.ts` records them per folder, so a change to one resolves only the folders that hold it. `scope.code` is decided from the consumer's
                                own config only (`okf/decisions/profile-code-trust.md`): `resolve.ts` takes `[profiles] allow_code` (absent means off, true from the files below turns it on, false wins across the
                                project file and the local overlay; a user-level or system config can only withhold, through `refusedBy` (its `true` is reported from `allowCodeIgnoredIn`, never obeyed); a `HostRestriction` holds it too) into `ResolvedProjectConfig.codeHold` (the one hold that decided:
                                switch, then place and owner, then grant, then the profile's own files; `covers: "profile"` for the last, which must never hold another bundle's profile),
                                and `set.ts`'s `codeFor` adds the checkouts' `trusted` (`trustedCheckouts`, read from the two files only; every checkout containing the bundle must be trusted) and holds the code of a config that is held (outside the working repository, or a file owned by another user) and of a bundle in a nested repository no trusted checkout holds; `--no-local` reads the overlay for what it withholds only (`readWithheldLocalFile`); `disallowed`/`untrusted` load the manifest and never import the module
    ruleModule.ts           -- RuleModule (`@public`), makeRuleModules (behind `ProfileResolver.resolveRules`): a `[markdown.custom_rules.<id>]` module through the gate of profile code (located and read as text, judged by path and digest, then imported by `plugins/moduleFile.ts`'s `importChecked`), with the last good rules kept while the grant covers their text;
                                mayRunCustomRules (no level can switch one on: nothing is read), ruleChecksOf (the checks the runner and `repository/lint.ts` add), sameRules. `set.ts` resolves them into `BundleSet.ruleModules`
  grants/                   -- the per-user profile-code grants (`okf/decisions/profile-code-grants.md`):
                                store.ts (the grants file `<data dir>/profile-grants.json`: `readGrants` (never fails; an untrusted file is `Unusable`),
                                `recordGrant`/`removeGrant`/`pruneGrants`/`removeAllGrants` (`@internal`, for the CLI alone: see below) under the kit's `AtomicFile.withLock` (a stale lock is taken over; the front end provides `CheckoutLockProcess`), `mergeGrant` (a pinned grant merges by manifest path with the root's earlier one; a mode or owner change replaces it whole), `GrantStoreError`, the strict schema and bounds),
                                reference.ts (`ProfileGrants` and `GrantOverride` Context.References: the default grants nothing, a front end provides
                                both through trustLayer.ts's `profileCodeTrust`, the one place `ProcessOwner`, `OKFIT_TRUSTED_ROOTS` (`parseTrustedRoots`) and `profileGrantsLayer` are put together; `lookupGrant`, `grantsNothing`,
                                `profileGrantsPath`), held.ts (`HeldReason`, `ProfileHeld`, `changedHold`, the hold texts and remedies, `ProfileGrantView`, `standingOf`),
                                judge.ts (`judgeCover`/`pinKeyOf`: a pinned grant covers a profile only at the digest it recorded), trust.ts (`planTrust`,
                                `applyTrust`, `TrustError`: what `okfit trust` plans over a resolution under no grants, and records; the plan's ownership check covers the same files the later run's does (`judgedConfigFiles`, each bundle's own `okfit.toml`, the profile files), and `applyTrust` judges the repository again under the written grant and takes the grant back, refusing, when the code would still be held). The grant decides inside
                                `judgeWorkingRepository`, `resolveProjectConfigFrom` and `set.ts`'s `codeFor`, and again in `ProfileResolver.resolveExternal`
                                by the digest the loader read; `BundleEntry.held`/`grant` and `ContextProfileSource.held`/`grant` report it
                                The four writers, `planTrust` and `applyTrust` leave through writers.ts, one `@internal` export in `index.ts`, and `stripInternal` in `tsconfig.json` keeps every
                                `@internal` export and member out of the published declarations. A declaration that names an `@internal` type must be
                                `@internal` too, or `effected package build` fails with `MISSING_EXPORT`
  mounts/
    plumbing.ts             -- MountPlumbing (Context.Service: inspect/mount/update), MountSpec, MountState, MountOutcome, MountGitError:
                                the only code that runs git commands which change a checkout (clone, submodule add/update --init,
                                fast-forward, cone sparse selection, gitlink stage, `.git/info/exclude`); input is plain plumbing,
                                no bundles or config; everything inside an existing checkout, read or write, runs in the kit's
                                untrusted mode with `reuse: "scope"` (the superproject's own operations, and clone / submodule add of a
                                missing checkout, do not), a skip is an outcome never an error, an access refusal (401 and 403
                                included) is `unavailable` on the success channel; fetch names the spec URL (never `origin`), nothing
                                recurses into a mounted repository's own submodules, and a sparse change that would delete ignored
                                files, an operation in progress (the kit's `workTreeState.operation`), a checkout wired to another
                                remote (`.gitmodules` or the superproject's `submodule.<n>.url`) or one whose own git config holds a key
                                outside the allow-list of what git writes for a checkout, or an allowed key whose value names a program (`update = !cmd`) or `ext::`/`fd::`
                                (`localConfig`), is a skip; a registered submodule
                                whose path is empty but whose `.git/modules/<name>` is still there is `leftover-module` (never initialised
                                over), and a repository at a registered path git reports not initialised is `not-initialized` (never
                                initialised over; the kit's `Gitmodules.resolveUrl` resolves a relative `.gitmodules` url as git does; the origin is read
                                as written, never through the user's `insteadOf`); a submodule `update` skips as `in-progress` when the
                                project itself is mid-operation or the gitlink conflicts; the checkout's own nested submodules never make it `dirty` (`nestedSubmodules`); a followed branch
                                gone from the remote is `no-followed-branch`; a state says how current its counts are: `fetchedNow` (this
                                operation fetched or cloned), `fetchProblem` (an `inspect({ fetch: true })` the remote refused) and
                                `pin.staged` (a new gitlink staged in the superproject and not committed)
    run.ts                  -- inspectCheckouts, mountCheckouts, updateCheckouts, mountUrl, CheckoutReport, UnknownCheckoutError: the
                                declared checkouts of a BundleSet mapped onto the plumbing. An `invalid` checkout (slice 1) gets no
                                call; an unmanaged one (`kind = "path"`) is inspected only (never fetched); a submodule must lie inside
                                the project root and the project's git work tree (a config error otherwise, and for one declared in the
                                local config); the plumbing gets `CheckoutEntry.real`, the path the resolver placed, and the project's
                                work tree as superproject; sequential; one checkout's git failure is its report's `error`
    declare.ts              -- declareCheckout (the whole edit through the kit's `AtomicFile.update` under ONE lock file per project beside the
                                project config, `<project file>.okfit-lock`, released on success, failure and interruption; the caller's
                                `check` (validation) runs inside the transform; a leftover lock is reported, never removed; the kit's
                                `AtomicFileLocked/Changed/GoneError` and `PlatformError` map to CheckoutConfig*Error at one place),
                                declareCheckoutText (pure: the kit's `TomlFormat.insertTableResult` adds a `[checkouts.<name>]` table keeping
                                every other byte, newline and BOM; one thin okfit rule keeps a comment that runs straight into the next
                                header with the table above it; the kit's refusals map to DeclareCheckoutError codes),
                                validateDeclaration (name rule, reserved names (`add`, `mount`, `update`), credential refusal for the project
                                file (`GitRemote.credentials`), schema checks on the values (structured issues through
                                `SchemaIssue.makeFormatterStandardSchemaV1`), and the per-checkout rules of run.ts over the candidate set;
                                writes nothing), DeclareCheckoutError, CheckoutConfigLockedError, CheckoutConfigChangedError,
                                CheckoutConfigGoneError, CheckoutConfigIoError, declarationHoldsCredential, RESERVED_CHECKOUT_NAMES:
                                `okfit bundles add`; init/gitignore.ts's ensureConfigFileIgnored makes a written local file git-ignored
  changedDuringLoad.ts     -- changedFiles, changedConceptIds, changedDirectories (internal): the files `Bundle.load` left out
                               as `read-changed`, so sync, mv, the migration fix and the verify batch refuse or skip
                               instead of writing something silently incomplete
  confinement.ts           -- escapesRoot, escapesBundle (a check, for a write or a skip decision; reads use core readConfinedBytes): a reserved index.md/log.md that leaves the
                               bundle by a link at the file or any directory above it (confineReal on the whole path; a missing file
                               resolves from its real ancestor; a dangling link counts); shared by sync and context. classifyLink (the one
                               `AtomicFile.checkConfined` call: Confined, Inside with the real location `resolved` or `wouldResolve`, or Outside
                               by the refusal's own `linkLeads`; a link loop and a dangling link whose text leads back to itself are Outside,
                               never a failure or a hang)
  cited/                    -- the files a concept cites (`okf/decisions/cited-code-changed-signal.md`):
                                digest.ts (fileDigest: one file, confined, bounded, never a special file), files.ts (readCited, the one function recording and
                                checking share; CITED_REASONS), record.ts (citedDigests: the map a verification writes, and what it left out),
                                signal.ts (CitedState, citedSignals over a bundle in one pass, changedFinding). `Engine.cited` answers for one concept
  context/
    run.ts                 -- runContext: index.md escapesRoot/stat only, never Bundle.load; an escaping index is absent
  trust/
    run.ts                 -- runContextTrust: the opt-in `context --trust` summary (loads the bundle; kept
                               out of context/ so run.ts stays bundle-free)
  edits/
    confinedWrite.ts        -- makeConfinedWriter, readKeepingBom, goneReason, linkedReason (all internal): the one writer of planned texts, shared by
                                `fixes/write.ts` and `migrate/fix.ts`: atomic, confined to a bundle's or the project's root (`WritePlace`), never through a link, refused when the file moved on
    FrontmatterEdits.ts     -- FrontmatterEdits (Context-free facade), UnsupportedFrontmatterError:
                               MarkdownEdits for a concept's top-level `status` scalar and its
                               `verified` list, whole-file offsets into the source as passed (BOM
                               included), over the verify/locate.ts and verify/splice.ts machinery
    bodyDigest.ts           -- rerecordBodyDigest (internal): re-record `x-okfit-integrity.generated.body` after a
                               writer changed the body, only when it matched the text before; an integrity block it
                               cannot edit is `unrecordable`, never forged
  engine/                   -- the engine over the fact graph; its public surface (makeEngine, Engine, resolveFolderSet,
                                runEntries and the event and state types) is in the barrel, the rest is internal (see
                                `okf/modules/engine.md#the-engine`). The fact graph is the kit package `@effected/facts`
                                (`FactGraph.make()`, `FactGraph.set`, `family.peek` answering an `Option`), not code in this
                                package: it is internal here, `src/index.ts` names nothing from it, and no file in the
                                workspace imports `effect/reactivity` (see `okf/decisions/fact-graph-on-effect-reactivity.md`)
    Engine.ts               -- makeEngine (public; `makeEngineWith` with no test extras), Engine, EngineOptions,
                                EngineFolderServices (includes ProfileResolver), EngineServices (public); makeGivenEngine (internal: takes only folders given with their set, so no discovery services; `run`, `runSet` and most engine tests), makeEngineWith (internal: the engine's own tests)
                                (both take a last `EngineExtra { checks? }` that replaces `BUILTIN_CHECKS`; only tests pass it), EngineShape (internal: Engine plus `snapshot`
                                and a `dispatch` that answers `recomputed`): events in, two lanes (the edit lane and the step
                                queue, one apply turn for both), queries from committed state. Both capture the building fiber's
                                services without its `Tracer.ParentSpan` and `CurrentStackFrame` (`capturedServices`), so a step's spans sit under the
                                `Engine.dispatch` that asked for it, whatever span the engine was built in
    events.ts               -- EngineEvent, EngineChange, FolderInput (internal member `given: GivenFolder`), FolderState, FailureSite, FailurePhase, FolderError,
                                BundleOutcome, EngineBundle, EngineOutcome (public); EventOutcome (internal: adds `recomputed`), BundleInputs (internal: what a bundle's folder entry gives its step)
    projectFolder.ts        -- projectFolder: the FolderInput of a directory, the one place it is built; every front end and given.ts use it
    given.ts                -- givenFolder, singleBundleFolder (internal): a folder whose set the caller holds; the engine reads no config for it
    failureSite.ts          -- namedPath (internal: the one place that knows where each member of `FolderError` keeps its path),
                                describeFolderError (public: a folder's error as text, a failed read led by its phase)
    run.ts                  -- resolveFolderSet, openDocuments, runEntries: the folder run recipe the CLI and the MCP server
                                share (add the folder, open the call's documents as buffers, validate the present entries, read
                                the run); adds no span, `Engine.dispatch` covers it
    bundleStep.ts           -- bundleStep, StepResult, ValidateSpan (makeValidateSpan: the engine's owner of the step's `Validate.run`
                                span from the instant it opens, ended exactly once; `BundleInputs.entryIssues` is added to its count): one bundle's validation over the overlay file system: reads the bundle fact,
                                computes the signals (`ReportFacts.trust`) and the run's migration report (a digest needs `Digest`, a migration
                                a file read, so neither is a fact compute: it commits their inputs as sources), and assembles the `RunResult` from the bundle fact,
                                `Validate.conformance`, and the report facts (the runner's diagnostics are merged in by `Engine`)
    reportFacts.ts          -- makeReportFacts, migrationKey, ownParse (internal): the facts a `RunResult` is assembled from: `legacyKeys[root]` (the ids that still carry a legacy key
                                name; a profile's findings are the checks' and `Engine.withChecks` splits them into `RunResult.profileDiagnostics`), families over the root's inputs and the bundle; `signal[root\0file]` (one concept's trust signal without the
                                clock, a fact over its `signalInput[root\0file]` source and `humans[root]`; `trust` hashes the digest a
                                bound verification needs outside the graph, only for a concept whose parse changed, and assembles the
                                bundle's `signals[root]` with the staleness at `now`; `ownParse` takes the documents fact's parse only when it is the bundle's own document and frontmatter) and `migration[root\0target]` (`migrationFindings`)
                                source families the step commits; all compared structurally, so a prose keystroke moves none of them
    setStep.ts              -- makeSetSteps: the set step (once per folder per event; loads the bundles to validate and those
                                their references point into),
                                reference contexts (and `Engine.referenceContext`, the query a front end follows one with), refused checkouts, setRun
    documents.ts            -- makeDocuments, makeDocumentReads (internal): each bundle's walk and each Markdown file's text are
                                sources (`walk[root]`, `text[root\0file]`), each parse is a fact (`parsed`, which also reads
                                `rootFallback[root]`, the root index's declared version), the bundle a step validates is the
                                `bundle[root]` fact assembled from them, and `linkTargets[root]`, `layout[root]` (what `missing-index`
                                reads), `walkFindings[root]` (what `load-walk` reads: the walk's findings, then each refused read's) and `declaredVersion[root]` project it; so does `conceptPaths[root]`, which files are concepts, equal as a set, read only for an override with `kinds`. `outline[root\0file]` (`Facts.Outline`: a concept's `MarkdownOutline`, a new value on every reparse,
                                never cut off because it holds its document) and `outlineShape[root\0file]` (`Facts.OutlineShape`: its offset-free
                                `shape` under `Equal.equals`, so a prose or offset-only edit leaves it and the checks that read it) and `prose[root\0file]` (`Facts.Prose`: core's lazy `Prose.of`, equal only to itself) are made on
                                first read, from the parse, and released before it. `markdown[root\0file]` (`Facts.Markdown`: the text and the parse of
                                any Markdown file, concept or not) is made on first read from the text, reuses a concept's own document, is
                                equal while the text is, and is released before the parse and the text. `suppressions[root\0file]` (`Facts.Suppressions`) is the `okfit-disable*` comments
                                of that parse, empty without a parse when the text names none. A `full` step
                                reads the whole bundle (`Bundle.read`); an `edit` step re-reads only the files touched since the
                                root was last read (`Bundle.readFile`) and reads the whole bundle when it has nothing to go on.
                                Reads go through the overlay file system
    boundedReads.ts         -- makeBoundedReads: the wait for the folders' reads under `EngineOptions.configReadLimit`, one limit for a
                                whole event (`begin`), three reads out at most. A read that runs
                                over is left on its own fiber, answers nothing and starts no second one while it is out (its end is `onLateReadEnd`); so
                                `folders.resolve` must write nothing but the plan it answers
    configFiles.ts          -- makeConfigFiles, stagedActions: the commit rule over config files (accepted or rejected whole).
                                `stage` reads a file and records nothing; the ConfigActions its Fate yields are applied in the
                                apply turn. Staged, Fate, ConfigAction, Rejection, SourceState, ConfigDelta
    folders.ts              -- makeFolders: which folders are known, what each resolves to, the roots they reach
                                (a root's inputs: `config/deciding.ts`'s `decidingView` over the folders by `FolderInput.order`; the
                                language server decides by the same function, so the two never follow different folders)
    resolveFolder.ts        -- resolveFolder: one folder's resolution from last good config values, as a plan of ConfigActions
                                that records nothing until the resolution's outcome is known
    render.ts               -- renderDiagnostics, rejectionDiagnostics (a rejection's text is untrusted)
    same.ts                 -- sameOption, identical: the equality a source uses
  checks/                   -- the check runner over the fact graph (internal):
                                outside.ts (makeOutside: `GitFacts` and `DiskFacts` for a check that declares `requires: ["git"|"disk"]`;
                                git answers are kept per (root, git revision, trust), the revision (work tree identity and the kit's
                                `Git.stamp` of `HEAD` and the index) read lazily, once per `full` event, by the first thing that asks git (or by
                                `refreshServices` when a stored git result needs it to be compared), so a bundle no check asks git
                                about spawns none; the work-tree members (`untrackedFiles`, `ignoredFiles`, `checkIgnore`,
                                `submoduleStatus`, `show` of a movable ref) are also kept per `diskRevision`, which every `full` event
                                moves, as are disk answers and `locate`; the runner stores the git revision a run's first answer was
                                made at beside its result (`service:disk` is a recorded revision), and a `git` check is never owed on `edit`),
                                engineChecks.ts (ENGINE_CHECKS, EngineChecks: the engine's own lints as memoized document-scope checks over
                                `GitFacts`/`DiskFacts`: `resources` and `surfaces` and `references` (`requires: ["disk"]`) and `untracked`
                                (`requires: ["git", "disk"]`, so never on an `edit` event); the bodies are the lints' own
                                (`resourceFindings`, `surfaceFindings`, `referenceFindings`, `untrackedFindings`), shared so the two cannot
                                drift; `cited-code` (`requires: ["disk"]`, `onEdit: "skip"`: it reads cited files, so no keystroke runs it; `resource-changed`); `secrets` (`requires: ["secrets"]`) reads only `EngineFacts.FileText`, a file's raw text; `EngineOptions.disabledChecks` (check ids) marks a check `disabled-by-front-end`, so it is not run and reports nothing),
                                engineFacts.ts (EngineFacts.ProjectRoot, the bundle's project root; EngineFacts.References, the set step's
                                reference context per bundle, a source family compared structurally by `sameReferenceContext`;
                                EngineFacts.DeclaredReferences, the names under the bundle's own `[references]`, sorted (a projection in configFacts.ts);
                                EngineFacts.CitedReferences, document scope: the declared roots of the names one document's `resource`
                                values cite (`citedNamesOf`), a family the runner keys by root and names, compared by `sameCitedReferences`;
                                `untracked` reads it and judges a reference only under a root with `ReferenceRoot.own`: the consumer's repository names it
                                and no declared checkout holds the directory it lands in; a root in a checkout is skipped without asking git),
                                referencedConcepts.ts (makeReferencedConcepts: `Facts.ReferencedConcepts` per root, a source family equal by content; `Runner.refreshServices` works it out after
                                the step read the bundle, from the set step's context and the disk answers of the `references` check, and only when a check that runs reads it),
                                status.ts (@public, the exception under checks/: CheckStatusEntry, CheckStatusName (the one status list), CheckLastRun, DescribeChecksInput,
                                describeChecks (pure: the built-in registry plus the loaded profile's `checks`, each with its severity (a profile code's default is its manifest's `[codes]` default, passed as `severityFor`'s `declared`; so is the runner's severity family's)
                                (`mixed` when its codes differ, or an override gives one of them another severity) and status: `planned` or `unavailable` (with its `reason`, one plain line) as declared, `disabled-by-front-end`
                                for a `disabledChecks` id, `disabled-by-config` when every code is `off`, else `implemented`;
                                `config-local-tracked`, `private-concept-named` and `checkout-unsettled` are set-step findings and never listed), ConfigSourceState and
                                describeConfigStates (each config source `committed`, or `rejected` with its reason as one plain line,
                                from `Engine.sources()`); `describeChecksOver` is the internal form over a registry the caller passes;
                                `Engine.checkStatus(root)` adds `last_run` (age against the engine clock, the stored refresh reason) from
                                `Runner.lastRuns(root)`; `okfit context` and `describe_vocabulary` call the pure two; a manifest check whose code did not load is listed after
                                the registry's with status `profile-code-disallowed` or `checkout-untrusted`, by `unloadedChecksOf`),
                                severity.ts (isConfigurableCode: a core lint code, a core-owned family's or a profile's; configuredScope: what the
                                config gives it, a base severity and overrides (core's `scopedSeverityFor`), where only a profile's code reads the profile's `[codes]` default; the runner and status.ts both use it;
                                `CodeScope` adds the prefix that makes a bundle path the config's; offEverywhere; kindOf: a file's `FileKind`),
                                fileFacts.ts (makeFileFacts: what the config says of one file of a root, by value: `levels[<root>\0<file>\0<codes>]`, the
                                level of each of a check's codes there, and `markdownSettings[<root>\0<file>]`, `Facts.MarkdownSettings`, from
                                configFacts.ts's `markdownScope[<root>]`; severityAtFile, the one resolution at a file. At the end of `due` and `settle` the
                                runner sweeps the ones no result is made from, of those made or left by a pair since the last sweep; `Runner.stats().held.fileFacts` counts them),
                                registry.ts (BUILTIN_CHECKS: the two load-time checks (`load-walk`, `load-document`), then core's checks in `LINT_CODE_ORDER` (`broken-links`, the
                                per-document lints, the bundle-level ones: `config-unknown-key`, `config-okf-version-stale`, `override-unmatched`, `scaffold-invalid` (reads `Facts.Scaffolds`), both halves of `actor-email`,
                                `missing-index`, `path-hidden-character`; last `stale`, `shape`, `shape-words`, `style-avoid`, `style-sentence-length`, `hard-wrapped-paragraph`, `cited-concept-missing` and `suppressions`, whose codes the runner gives) and profiles' two `generated-at-drift` checks, `Provenance.bodyCheck` and `Provenance.gitCheck`, then profiles' `Trust.check` (`verified-drift`), then engineChecks.ts's four (see below), last core's `markdown`; a root's checks are these plus its loaded profile's `checks` and its plugins' (`compositionOf`; software-project's `publications`), validated when first seen (an id in both lists is a defect), pruned and released with the root's other results when the profile changes;
                                PRODUCER_ORDER: core's LINT_CODE_ORDER then `generated-at-drift`, the order of a file's findings in a report;
                                rankOf(code, checkId): the load-time codes all rank -1, ahead of every producer, so a file's load findings lead
                                it in the load's order; core's codes (and `generated-at-drift`) rank by code; the trailing checks (`verified-drift`,
                                `resources`, `untracked`, `publications`, `surfaces`, `references`: TRAILING_ORDER) rank by the check that reported,
                                so `resource-outside-project`, which two checks report, sits in each one's own place; a core-owned family's code ranks after all of those, in the families' order),
                                configFacts.ts (makeConfigFacts: `Facts.TypeRules` (REC-8: only `concepts` and, per type, `required`, `require_verified`, `fields` (core's `TYPE_RULE_KEYS`; a description edit reruns no reader), an allow-list, so a later `[types.<Name>]` key is left out until it has a projection), `Shapes` (every type's `Shape.resolve`d shape in one map for the bundle; a type with none, or `false`, has no entry), `Style` (the writing style the config selects, `Style.resolve`), `Tags` (the tag definitions and `[concepts.tags] required`), `Scaffolds` (each type's `Scaffold.of` Result, held as a failure rather than reported: a finding for a bad scaffold is the new-codes work, so it waits for a new lint code), `Actors`, `ConfigFile` (its `extensionKeys`, the top-level unknown keys, and its `unknownPaths`, the keys of `OkfitConfig.unknownPaths` sorted: the dotted keys the config wire ignored under a known table, from any config file; `config-unknown-key` reports the top-level ones first), `UnknownLintKeys` (core's `unknownFamilyKeys` under the bundle's profile), `OverrideSelectors` (without an override whose `files` and `kinds` are the profile's own) and `NonConcepts`, each a
                                family fact over the root's inputs source holding only its part of the config, under structural
                                equality, so another key's change does not move it),
                                runner.ts (makeRunner: `due` the runs a check owes a root, `run` them (each inside the bundle's `repositoryTrustFor`, which
                                the engine passes as `under`, so a trust captured at build never overrides it), `settle` (the engine calls it in the same
                                synchronous block as the commit of the run's results, so a run never committed leaves its pair owed), `diagnosticsOf`,
                                `prune` and `release`; `clock`, the one `now` source behind `Facts.Now`, which the engine sets in
                                `apply` on every `full` event and on the first event of either tier that validates something; a memoized check's `run`
                                input carries no `now`):
                                - owed: a check whose read facts' revisions moved, or the levels it reports at, or with no stored result: a
                                  document run records one `levels` fact for its document (fileFacts.ts) and one for each other file its
                                  findings name (`StoredResult.elsewhere`), so a `[lint]` or `[overrides]` edit reruns only the documents whose
                                  levels it changes; a bundle run records each code's `severity[<root>\0<code>]`; a check whose codes are all `off`, in `[lint]` and in every override, is not run.
                                  The severity fact holds a `CodeScope` and each finding is resolved at its own file (one about no file at the base).
                                  A document run whose codes are all off at its file stores an empty result. A bundle check with a `kinds` override of one of
                                  its codes also depends on `conceptPaths`
                                  An `edit` event asks only about the pairs (check x scope key) whose nodes the graph's
                                  `watch` told the runner moved; a `full` event asks about every pair (`Runner.stats`
                                  counts the stored results examined; `__test__/utils/scanRunner.ts` is the old scan, the fuzz's oracle)
                                - an opaque check never runs on an `edit` event; on a `full` one it runs when
                                  `EngineEvent.refresh` asks, its reads moved, it has no result, or its `refresh` policy
                                  answers refresh (`maxAge`: age at the event's `now` >= it; `check`: asked on every `full`
                                  event over the facts it lists; no policy: every `full` event)
                                - the input a memoized check receives names the check's codes that are `off` (`off`: at the file for a document run, everywhere for a bundle run); a document-scope
                                  check that fails the same way for several documents leaves one diagnostic per document; the CLI and the MCP
                                  `validate_bundle` fold them with `foldCheckFailures` (render/failures.ts) after their own scope is applied
                                - `EngineOptions.disabledChecks` ids that name no check (of the registry, of any named profile, or the set step's
                                  `config-local-tracked`, `private-concept-named` and `checkout-unsettled`) are logged once as a warning when the engine is built (`unknownDisabled`; the profile check ids come from the resolver's `checkIds` when one is provided: always for a folder engine, optionally (`Effect.serviceOption`) for one of given folders)
                                - a refresh request on a `full` event also owes every memoized check that requires `git` or `disk`,
                                  and drops what `GitFacts`/`DiskFacts` kept for the root, so each asks afresh
                                - a result stamped after the event's `now` is owed without asking the policy; a `check`
                                  that throws reruns the check and adds one diagnostic naming the failure, and the result
                                  that carries it is owed again on the next `full` event,
                                  and so is a result whose run failed (not on `edit`)
                                - the runner is total over a check: a `run` that throws or returns no Effect (`Effect.suspend`), a success that is no
                                  list of well-formed diagnostics (`resultProblem`) and a failure with no text form (`describeThrown`) are each one failure
                                  naming the check; the text of a check that is not in `env.checks` (a profile's) goes through `untrustedLine` in `admit` and
                                  `aboutCheck`, a built-in's is untouched
                                - the answer's reason is stored on the result; each run opens a `Check.run` span, ids and
                                  roles only
                                - results go in the `result[<id>\0<root>\0<file>]` source family; a failed run (a typed
                                  failure or a defect) is one diagnostic naming the check, under the first code that is not
                                  `off` at its configured severity, its cause logged and its span ended as a failure or a
                                  defect; a diagnostic of an undeclared code is dropped for one such diagnostic; on an `edit`
                                  event an opaque result withholds the diagnostics of a file whose parse moved since it ran
                                - `diagnosticsOf` applies the suppression comments last (`applyComments`), after an `edit` event's withholding; a report
                                  with comments is never kept, and one with none takes the path it always took. A finding `aboutCheck` made is never suppressed
                                The engine runs it after each step and merges the diagnostics into the published
                                `RunResult.report.lint`: a step's lint is the runner's diagnostics and nothing else
  secrets/                  -- the `secrets` check's scanner (`okf/modules/engine.md#secrets`): engine.ts (SecretEngine, the seam a test fakes),
                                betterleaks.ts (betterleaksLayer: the only file that names the SDK), config.ts, policy.ts (whose rules scan a mounted
                                bundle), scanner.ts (makeSecrets), position.ts, findings.ts, mask.ts,
                                reader.ts (makeSecretsReader: scans a text in hand, with no check run), describe.ts (every word a front end says when it was not checked; openSecrets, the asker that shares its scanners)
  facts/
    keys.ts                 -- `memberKey`/`rootOfKey`/`fileOfKey`/`inRoot`, the one format of a `root\0file` member key (pure strings); the
                                graph itself is `@effected/facts` (its `FactGraph.watch` and `FactGraph.nodeId` tell the runner what
                                moved), see `okf/decisions/fact-graph-on-effect-reactivity.md`
  external/
    ExternalReferences.ts    -- ReferenceState, ReferenceCheck, ExternalReferences.layerNoop
                                 (phase 7 adds layerHttp)
  validate/
    run.ts                 -- Now (Context.Service), RunOptions (projectRoot required; optional `tier` (`full` by default, `edit` is
                                `--skip-provenance`: no git command), `target`, `bundleName`, `references`; internal `disabledChecks`),
                                RunResult (`migration`), run: one batch on a fresh engine (`makeGivenEngine`) given a folder of the bundle alone, which
                                validates it at the tier; the engine reads the bundle itself
    neededBundles.ts       -- neededBundles, narrowedTo (internal): which present bundles a selection needs (itself and those its
                                declared reference roots overlap; not followed further); the one rule of runSet and the set step
    runSet.ts              -- runSet: gives the set to one fresh engine as a folder and validates the requested present entries in one event at
                                `tier`, so the engine reads each needed bundle once and the set is resolved once, by the caller; answers `Engine.setRun`: each entry's issues, the set's `checkout-unsettled` and, on the `full` tier,
                                the set's `config-local-tracked` and `private-concept-named`, less those in `disabledChecks`
    privateNames.ts        -- privateNameFindings: `private-concept-named`, a CLAUDE.md, AGENTS.md or README.md outside every bundle that names a
                                concept of a private bundle (`BundleEntry.private`); its message, spans and logs never hold what was named
    repository.ts           -- withinRoot, resourceCandidates, locateResource: a repository `resource` is
                                checked only inside the project root (R1); resource-outside-project
    references.ts           -- ReferenceContext, ReferenceResolution, resolveReference, referenceFindings (the `references` check's body): a named reference
                                `<name>:<path>` resolved under a reference root (concept in a loaded bundle, file, not-mounted,
                                missing, undeclared); the path is confined to the root (lexical, then confineReal); the set
                                step builds each bundle's context, `RunOptions.references` carries one into `run`; loadSet
                                (every present bundle or a failure, for runSetGraph and front ends) and loadEach (each present bundle or its
                                own load error); undeclaredRenders (a Publication's named render sources, the one thing the check judges in a
                                bundle that declares no references)
    resources.ts / untracked.ts / surfaces.ts -- resourceFindings, untrackedFindings, surfaceFindings: the bodies of the
                                `resources`, `untracked` and `surfaces` checks (each takes the project root); the lints
                                themselves are checks of the engine (`ENGINE_CHECKS`)
  query/
    ConceptQuery.ts          -- ConceptFilter, ConceptLink, ConceptNeighbor, ConceptQuery.list/get/neighbors
                                (read-only bundle queries; the MCP tools and `okfit query` share them)
  overlay/
    layer.ts               -- OverlayDocuments (Context.Service), makeOverlayFileSystem,
                               layerOverlayFileSystem: editor buffers shadowing the ambient FileSystem; an open
                               document reads as its file on disk would (readFileString and open drop one leading
                               BOM, readFile keeps the raw bytes)
    documents.ts           -- DocumentInput, resolveDocumentPath, provideDocuments, and (internal) checkDocuments: the one set of
                               path checks the CLI --document flag and MCP documents input share, through `provideDocuments` and
                               the engine's `openDocuments`
  session/
    tier.ts                 -- RevalidateTier, RevalidateError (public types the step and its callers share)
    concept.ts                -- conceptFor: the loaded concept at an absolute path under bundle.root
    diff.ts                  -- groupByFile, diffDiagnostics (pure, engine-internal)
    range.ts                  -- withFallbackRange: range-less finding -> frontmatter block
  targets/
    resolve.ts               -- Targets.resolve/suggest, ResolvedTarget: the shared concept-target resolver
                                (absolute, cwd-relative, id; all or nothing)
  fixes/
    plan.ts                 -- FixableFile, PlannedFix, FixRounds, planFixes: the rounds (at most ten) over texts and a `check` that judges them again;
                                the `markdown` group by the kit's policy, the others in report order, a loser waiting for the next round;
                                a file still changing at the last round is `unsettled` and has no edit
    apply.ts                -- ApplyFixesOptions, AppliedFixes, applyFixes: one bundle's safe fixes planned on an engine (`Engine.fixes`) and written;
                                touches no stamp or digest and names the verified concepts that drift; an unsettled, unreadable
                                or not UTF-8 file is `refused`; a failed write is `FixWriteError`
    write.ts                -- writeFixes, selects, RefusedFix (internal): what `applyFixes` and `fixRepository` do with a plan: refuse, write, report
  repository/               -- the Markdown files outside every bundle that `[markdown] files` names (`okf/decisions/repository-scope.md`)
    files.ts                -- lintsRepositoryFiles, repositoryFiles (git's list, or a pruned walk where there is no repository, git installed or not; asks nothing when the
                                config names no files), repositoryCandidate (one path, git not asked), RepositoryFilesError (exit 3)
    lint.ts                 -- repositoryLinter, textLinter: judge a text by core's `documents: "all"` checks, pure (no graph, disk or git); textLinter also as
                                a file of a bundle, and says how many rules are on
    run.ts                  -- lintRepository: read confined, bounded at 1 MiB, and judged; what was not read is named. isRepositoryFileTooLarge: the bound, for a text in hand
    fix.ts                  -- fixRepository: the safe fixes, confined to the project root
    importMarkdownlint.ts   -- markdownlintToToml (pure), importMarkdownlint, MarkdownImportError: a markdownlint options file as okfit's tables; the only
                                place one is read, as data, and a config that is a program is refused unread
  migrate/
    findings.ts             -- MigrationCode, MigrationFixKind, MigrationFinding, migrationFindings: what reads
                                differently under a target OKF version (pure); `validate --target` tags them
                                `source: "migrate"`, and they never count toward an exit code (R50);
                                `readsOlderThan` (`@internal`, not in the barrel): whether a bundle reads as older
                                than a target (equals `OkfVersion.legacyFallbacks` for 0.3; an unparsable declaration
                                reads as current)
    refusals.ts             -- MigrationRefusal, MigrationRefusalCause (why a fix was refused, as data), migrationRefusalText: the reason
                                without the CLI's flags, for the editor and MCP; `reason` itself is what the CLI prints
    fix.ts                  -- MigrationFixOptions, ApplyMigrationFixesOptions, MigrationFixPlan, planMigrationFixes, applyMigrationFixes: the two safe
                                fixes (declare `okf_version`, root a root-fallback-only reference); plan reads the root
                                `index.md` itself and the non-concept Markdown (`readMarkdownSources`), writes nothing; apply writes atomically after the whole plan; the version
                                fix is refused while any root-only reference stays (R41); re-records only
                                `x-okfit-integrity.generated.body` (R44)
  new/
    run.ts                  -- NewPlan, planNew, runNew: `okfit new`'s plan/apply: renders the type's scaffold (`scaffoldOf`, the
                                same resolver `scaffoldsOf` and `okfit context` use) with the options, the config's agent and
                                the clock, checks the destination (a link at or above it, an existing entry, or a sibling whose name differs only in letter
                                case or NFC form, refuses),
                                then `AtomicFile.makeParents` and `AtomicFile.create` confined to the bundle root; guardWrite
                                on the `entry`
  move/
    across.ts                -- LeftReason, LeftReference, OtherBundleEdits, planAcross: the edits in the other present, writable
                                bundles of the set (named references, sibling body links), what is left there and why, and the
                                bundles not mounted; only a file that changed while it was read refuses
    edits.ts                 -- MoveEdit (`before` is the text it was computed from), LoadedText, editText, stillAsLoaded, occupied
    references.ts           -- Reference, ReferenceSource, referencesOf, rewriteReference: find every reference in a
                                concept or other parsed file (body links, images, definitions; path-valued
                                frontmatter; x-okfit-renders[].path) and rewrite one keeping its spelling (pure); locatedValues, which
                                referencesOf is built on
    spelling.ts              -- respellNamed, respellSibling, fitsAt: a reference from another bundle in its author's spelling (pure)
    run.ts                   -- MovePlan, planMove, runMove: `okfit mv`'s plan/apply over `set`: every file read is compared with
                                the disk before the first write, then the other bundles, the own bundle and the rename are
                                written; no rollback, a failure part way is MoveWriteError; also scans
                                and rewrites links in `.md` files that are not concepts (no frontmatter or no
                                `type`), refusing only a file it cannot read (unclosed or unparseable frontmatter); keeps a
                                file's BOM and, when a concept's recorded body digest matched before the move,
                                re-records it (so `sync` keeps `generated.at`); a stale, absent or old-key-name
                                digest is not re-recorded (`sync` then re-stamps it, or reports a concept it cannot edit);
                                makes the destination's directories with `AtomicFile.makeParents`, one confined level at
                                a time, and checks them again before the rename; guardWrite on the `entry`
    sources.ts               -- MarkdownSources, readMarkdownSources: the `.md` files that are not loaded concepts,
                                parsed for scanning (`reserved: true` adds each index.md and log.md with `raw: {}`),
                                plus the ones that cannot be read (`unreadable`, `changed` among them) and the ones that link out after the load (`escaped`); shared by `okfit mv` and the migration report/fix
  verify/
    locate.ts               -- Located, locate, stripBom, documentNewline, TopLevelScalarLocated,
                                locateTopLevelScalar (pure)
    select.ts                -- VerifyBatchSkipReason, NotCurrentDetail, VerifySkip, AttestableSelection, notCurrentAt, notCurrentDetail, selectAttestable,
                                 PickerCandidate, selectPickerCandidates (pure)
    splice.ts                -- SpliceTarget, VerifyEntry, splice, spliceTopLevelScalar
                                 (pure, never a YAML serialiser)
    plan.ts                   -- planVerifySet, VerifySetPlan, VerifyBundlePlan (Ready: identity, candidates, leftOut; Refused: reason,
                                  one plain line cut at 500, exitCode, pending), VerifyRefusalReason (read-only, no-identity, actor-not-allowed,
                                  unreadable), PlanVerifySetOptions: per bundle of a set, who the user is there and whether it accepts
                                  them, over the picker and stale loaders inside `repositoryTrustFor`'s scope; the identity (`okfit.actor`, else
                                  `user.name`/`user.email`) is a plain `configGet` of that bundle's own repository that the checkout
                                  trust rules do not gate (only a writer of that checkout's local git config sets it); a bundle's
                                  typed failure is its Refused entry, never the run's; reads only
    run.ts                    -- VerifyOptions, VerifyResult, runVerify: loads the bundle,
                                  resolves the actor, splices, and writes atomically; also
                                  runVerifyBatch, runVerifyIds (explicit ids, optional promote),
                                  futureAtRefusal (pure; `runVerify`, `runVerifyBatch` and `runVerifyIds` call it first when
                                  `now` is set, the CLI right after decoding `--at`, before it reads the config),
                                  loadPickerCandidates, loadStaleCandidates (both also return `leftOut`, a `VerifySkip` per concept)
                                  and loadPreviews (the picker's per-drifted-row changeSince)
                                  The write path (`prepareVerify`: single, batch, ids, `stale --verify`) and the prompt path
                                  (`inspectDrift`) both ask `notCurrentRefusal` after `unknownStatusRefusal`: an `at` before the
                                  concept's `generated.at` (`--at`, or a `generated.at` in the future) fails `VerifyNotCurrentError`
                                  (`kind` is `blocked` beyond the 5-minute tolerance when a verification dated between now and the stamp (`blockedBy`) would count
                                  if sync re-stamped it, so sync skips it; else `future` beyond the tolerance, `near-future` within it, absent
                                  when `now` is unknown or `generated.at` is not later than `now`, so only the verification time is early) and writes nothing; a batch, an id list and both
                                  pickers instead skip such a concept (`not-current`, carrying `notCurrentDetail`) and verify the rest (#470;
                                  OKF 0.3 5.3, R33); `runVerifyIds` also skips an unknown status (`unknown-status`, with the raw `status`, checked before
                                  `not-current`) and verifies the rest instead of failing (#507). `runVerifyIds` and `runVerify` take `shown`, the
                                  file text a person was shown (not the digest, which leaves out the `status` and `stale_after` it rewrites): a concept that differs, or is gone, is `changed-since-shown`
                                  (#605). Every writer compares the file with the text it read, at the plan and again just before the
                                  write (`movedSince`): an edit or deletion in between is `changed-during-read`
  sync/
    generated.ts              -- locateGenerated, GeneratedLocated, spliceGenerated; syncGenerated stamps
                                  min(commit instant, binding.at) when x-okfit-integrity.verified binds the latest human
                                  entry and covers the current content, unless binding.at is earlier than
                                  the concept's existing generated.at (OKF 0.3 5.2, R30); with `now` set (#471) a
                                  generated.at more than 5 minutes later than now is re-stamped to now even behind a
                                  matching digest, and a drifted concept's stamp is clamped to now; sync skips the re-stamp
                                  (`verified-after-now`) when it would make a verification count, and leaves the
                                  clamp off (the derived stamp stands) when the clamp would make a verification count; a changed
                                  concept's stamp is also never moved back below the stamp it replaces when a verification falls
                                  between the two (the existing stamp is kept, the digest is re-recorded). A stamp left more than
                                  5 minutes ahead by a hold is reported `verified-after-now` on that run (a changed concept is in both
                                  `written` and `skipped`); a kept future stamp that guards nothing after now is re-stamped to now (`settle`, #509)
    index.ts                   -- syncIndex
    staged.ts                   -- committedView (--staged index mode lists the git index, #142)
    log.ts                      -- mergeLog (a `## ` section that is not a date stays verbatim after the dated group above it), syncLog
    write.ts                     -- writeConfined (every sync and verify write: `AtomicFile.write` with `confineTo` the bundle root, so
                                  nothing is written through a link; a refusal is the answer `symlinked` or `symlink-escape`, read off the
                                  refusal's own `linkLeads`, never asked a second time, #534), linkedAt (`classifyLink` as a skip reason, for the
                                  pre-checks that have no refusal to read; verify and `sync --publication` report it as it is, `symlinked` or `symlink-escape`; a link cycle is a `symlink-escape` skip), readConfined (the read of a file a writer edits: `AtomicFile.readText` with
                                  `confineTo`, a link is a `refused` answer, #524), writeAtomic (the
                                  unconfined write, used by no writer, only its own tests; a writer that edits loader-read text reads the BOM it must
                                  give back with `AtomicFile.readText`),
                                  readOptionalOrSkip (a link at the file or above it is a skip first; then `AtomicFile.readText`
                                  with `links: "resolve"`: contained by real path,
                                  strict UTF-8; BOM and the file's first newline; a refused read is a `skip` answer from the refusal's
                                  own `linkLeads` and `changed` reason, symlinked, symlink-escape or changed-during-read), Newline, withNewline, toLf
    run.ts                        -- SkipReason, SyncMode/Options/Result, runSync; `SyncOptions.concepts` narrows generated mode to the named concepts
    stamp.ts                      -- stampConcepts (MCP `apply_generated_stamps`): generated mode over the named concepts, one file written at a time
                                  through applySyncPlan; what is refused is a skip, a failed write is FixWriteError
    skipText.ts                   -- syncSkipText: the sentence of each SkipReason, for the CLI and MCP; the caller says how to sync again
  submit/
    inflight.ts               -- InFlightRecord (`okfit-submit.json` in the checkout's git directory, version 2; reads version 1),
                                  InFlightEntry, InFlightFile, InFlightRecordError
    lock.ts                    -- withCheckoutLock (`okfit-settle.lock` in the git directory: the kit's `AtomicFile.withLock`,
                                  confined to it; a stale lock is taken over by the kit), CheckoutBusy, CheckoutLockProcess (the pid and
                                  is-running seam a front end provides; the default takes over by age alone)
    leftoverTrees.ts           -- clearLeftoverTrees (removes the registered worktrees `owned` picks, then a branch, that a killed run
                                  left; the caller holds the lock and has checked the branch holds no commit but okfit's own),
                                  isTempTree, clearReplayLeftovers (the `okfit-submit/<topic>` branches and worktrees a killed replay
                                  left, only those it can tell are okfit's, and never one with a file not committed beside okfit's own
                                  commit; submit and settle call it under the lock before they push
                                  or move anything) (all `@internal`)
    blobs.ts                   -- a file as mode and blob id (`At`), filesOf (a tree's), treeWith (a tree with edits, over a temporary
                                  index), mergeAt (one file merged three-way), plumb (all `@internal`)
    writeBack.ts               -- readForWrite, writeFiles (files written into the checkout, each checked to be what was read),
                                  listedAs (a file's marker baseline) (all `@internal`)
    whole.ts                   -- missingFrom: the files whose change by a pushed commit is not in what an update would push (`@internal`)
  settle/
    carried.ts                 -- the working edits as a commit under `refs/worktree/okfit/carried` while a move is made: setAside, pin,
                                  unpin, readSetAside (all `@internal`)
    putBack.ts                 -- putBackCarried: a stopped move's edits back into the files (`@internal`)
    restore.ts                 -- restoreEntry: `settle --restore` (`@internal`)
    trust.ts                   -- which commits of the in-flight record the checkout holds and which okfit made (all `@internal`): readHeld,
                                  heldBy, heldBeyondBase (a failed git read is a typed failure, never "not held"), okfitMade, namesEntry,
                                  hasTrailers, untrustedIndexes, awaitsMove, splitRetired, strandedBuilt, goneBuilt, orphansHeld, retiredLeft,
                                  readAdoption (a local commit okfit made and a stopped run never recorded), and the words and way back a
                                  refusal over unrecorded or lost commits prints (shownCommits, latestLocal, cleanTip, inFlightCommits,
                                  comesBack: whether a settle could put an entry's lost local commit back, madeEarlier: whether a
                                  commit reads as an older one okfit made for an entry in flight)
    unsettled.ts               -- unsettledOf: the `checkout-unsettled` findings of a set and the records they were read from (`BundleSet.unsettled`,
                                  set by `resolveFolder`; the set step asks for a set the caller gave), CHECKOUT_UNSETTLED (all `@internal`). The engine's steps load it and submit
                                  loads the engine, so what it loads must not reach either: a cycle leaves trust.ts's `okf/local` ref undefined
  init/
    scaffold.ts                   -- CONFIG_RELATIVE_PATH, ScaffoldOptions, ScaffoldFile,
                                      configValue, targetPaths, files (pure/Effect-typed, no process);
                                      KNOWLEDGE_REPO_CONFIG, knowledgeRepoTargets (`init --knowledge-repo`)
  render/
    context.ts                     -- ContextEnvelope/ContextType/ContextTag/ContextCheckoutEnvelope, contextEnvelope (envelope half;
                                    `checkouts` is omitted when none are declared; `checks` and `config_states` are always present and
                                    required inputs of `contextEnvelope`)
    security.ts                      -- SecurityStatus, securityStatus: what is checked in a project and what is not (`okfit context` and `list_bundles`; no bundle loaded, nothing scanned), secrets asked per present bundle as a run asks (`securityRun.test.ts` compares the two); PluginHooks, what `OKFIT_HOOKS` says, from the front end
    verify.ts                       -- VerifyEnvelope, verifyEnvelope (envelope half)
    query.ts                         -- ConceptSummary, toConceptSummary, Query{List,Get,Neighbors}Envelope + builders
    set.ts                           -- collectSet (a mounted code repository's findings are `uncounted` unless `listed`), describeBundle (the `bundles` entry of one bundle), setEnvelope (the JSON envelope of a run
                                    over a set, shared by the CLI and the MCP server), setLevelFindings (the findings of the set itself)
    bundleRows.ts                    -- bundleRows, BundleRow: one row per declared bundle (what `describeBundle` says, `own`, purpose, description,
                                    `read_only_by`; `concepts` null when absent or unloadable), raw text; MCP's `list_bundles` and the LSP's
                                    `okfit/bundles` answer from it, the second with the bundles it already holds (`load`)
    stale.ts                         -- staleSetReport (the stale envelope of a run over entries of a set, as `okfit stale --format json` prints it)
    markdownRules.ts          the markdown rules that report in a bundle, for the context envelope
    plainLine.ts                     -- plainLine, untrustedLine (500), UNTRUSTED_LINE_CAP: thin wrappers over the kit's `UntrustedText.line` (invisible/bidi/TAG removed, controls, breaks and blank fillers to a space, whitespace collapsed; a joiner between pictographs kept); names and paths use `UntrustedText.verbatim` directly, and the CLI's oneLine calls `UntrustedText.line` in `whitespace: "preserve"` mode
    source.ts                        -- DiagnosticSource (the typed set: core's CodeSource and "migrate"), KNOWN_SOURCES, ReportSource (the open string of published JSON)
    sort.ts                          -- RenderedDiagnostic, collect (a lint finding of a core-owned family takes the family's source), sort (pure)
    json.ts                           -- JsonDiagnostic/Envelope/ErrorEnvelope/Summary (`fix`, `target`, `migration_findings`), json, jsonError (pure)
    exit.ts                           -- Tally, tally, forDiagnostics (pure)
    grants.ts                          -- TrustEnvelope, trustEnvelope, TrustGrantRow (`okfit trust` and `okfit untrust --format json`)
    move.ts                            -- MoveEnvelope, moveEnvelope (envelope half)
    new.ts                             -- NewEnvelope, newEnvelope (envelope half of `okfit new`)
    bundles.ts                         -- BundlesEnvelope, bundlesEnvelope: `okfit bundles` / `bundles mount` / `bundles update` (exit_code 1 only when a checkout has an `error`)
    sync.ts                            -- SyncEnvelope (optional `clock_behind`, #509), SyncModeEnvelope, syncEnvelope (envelope half)
  index.ts                            -- public barrel; this is what @okfit/cli, @okfit/mcp and @okfit/lsp import. A name is in it
                                         when another package imports it, or a public signature names it (API Extractor reports
                                         the second as `ae-forgotten-export`); every export is `@public`, bar `Now` (see below). A
                                         file's headline exports in this tree may therefore be internal to the package
```

The Layout tree above is a map, not a substitute for reading source: it
names files and their headline exports, not every symbol. Read the file
before assuming its export list from this tree alone.

Tests live in `__test__/`, never in `src/`; see `__test__/CLAUDE.md`.

## Rules

- Effect v4 only, at the version in `catalog:effected`. Consult
  `.repos/effect/packages/effect/src` for what v4 exports; `node_modules`
  wins on disagreement.
- **Process boundary, enforced by `__test__/boundaries.test.ts` -- with
  exactly one allowlisted file.** No file under `src/` reads `process`
  except `version.ts`, whose `process.env.__PACKAGE_VERSION__` is not a
  runtime read at all: the bundler replaces it with a string literal at
  build time (K-32), the same carve-out `@okfit/cli` and `@okfit/mcp`
  document for their own `version.ts`. Do not widen the allowlist. This
  package is a library both a CLI and an MCP server import: a real
  `process` read here would be a runtime environment read baked into
  whichever front end imports it first, defeating the point of sharing the
  code. The boundary test was probed against a deliberate violation to
  confirm it genuinely fails, not just that it passes on the current tree.
- **Dependency closure (K-35).** `package.json`'s `dependencies` block is
  the full runtime closure this package's own code, plus core's and
  profiles' peers, needs: `@okfit/core`'s peers (`effect`,
  `@effected/config-file`, `@effected/glob`, `@effected/jsonc`,
  `@effected/markdown`, `@effected/markdown-lint`, `@effected/toml`, `@effected/walker`,
  `@effected/yaml`), `@okfit/profiles`'s peers (`@effected/git`,
  `@effected/glob`, `@effected/jsonc`, `@effected/markdown`, `@effected/walker`,
  `@okfit/core`), and the engine's own wiring
  (`@effected/app`, `@effected/commands`, `@effected/files`, `@effected/package-json`, `@effected/xdg`, `@effected/store`,
  `@effect/platform-node`). Several of these are never imported directly by
  a file under `src/` -- they satisfy a peer of a dependency this package
  DOES import directly. Do not "clean up" an apparently-unused entry:
  removing one breaks whichever dependency declared it as a peer, at
  install time, not at a lint pass that can catch it.
- **The XDG namespace literal exists exactly once.** `OKFIT_APP_NAMESPACE`
  in `platform.ts` is the only place the `"okfit"` application namespace is
  spelled out; every front end provides `OkfitPlatform`
  wholesale (through `configServicesLayer`) rather than rebuilding an `AppDirs.layer` call of their own, so
  the two front ends resolve the same user config directory structurally,
  not by two copies agreeing.
- Tests live in `__test__/`, never in `src/`.
- Relative imports use `.js` extensions; built-ins use `node:`. Type imports
  are separate `import type` statements. TSDoc `@public` on every `src/`
  export. Tab indentation.
- `effected.toml` keeps three `ae-forgotten-export` suppressions: `_base`,
  for the inline `Schema.TaggedError` classes (`errors.ts`), `"Now"`, and `ProfileSpec`/`ProfileScope`/`ExternalOutcome`
  (`@internal`, kept out of the barrel: a scope that says `run` imports a profile's code with no gate, and
  `ProfileResolverShape.resolveExternal` is `@internal`; no other package imports them).
  `validate/run.ts`'s `Now` IS exported from the barrel (`index.ts:36`),
  kept `@internal`. K-49 kept `Now` out of the barrel when `commands/` and
  `validate/run.ts` lived in one package (a same-package import could reach
  `src/` directly); now that they are split across `@okfit/cli` and
  `@okfit/engine`, a cross-package import cannot reach into `src/`, so
  `@okfit/cli`'s `main.ts` can only get `Now` through this barrel. These
  suppressions are load-bearing here -- `dist/prod/issues.json`'s
  `suppressed` array is non-empty. A rule list replaces the bundler's
  default, so `_base` is restated beside `"Now"`. `@okfit/cli`'s own
  `effected.toml` carries no rules: both symbols now live here.
- "Was this a confinement refusal?" is the kit's `isConfinementRefusal` (the getter on an
  `AtomicFile*Error`, `AtomicFile.isConfinementRefusal` on an unwrapped `PlatformError`), never
  `operation === "confine"` or a hand-matched `PermissionDenied`: a missing root is a "confine"
  failure that is no refusal, and `update` reports a refused lock path as `operation: "lock"`.
- Commits are conventional, DCO signed, and never on `main`.
- Telemetry: `okf/interfaces/telemetry.md` is the contract for OTLP export at the three entry points.
