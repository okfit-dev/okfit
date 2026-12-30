# Test Directory

The root `vitest.config.ts` lists this package as a Vitest project. Tests live here in
`__test__/`, not co-located in `src/`.

## Directory Structure

```text
__test__/
  checks/              # checks/refresh.test.ts: an opaque check's `refresh` policy (`maxAge`, a `check` function), the refresh request
                        # (`EngineEvent.refresh`) and the `Check.run` span, with the clock moved through `event.now`;
                        # checks/outside.test.ts: `GitFacts` and `DiskFacts` (one git spawn per question per revision, the git revision read, disk answers per
                        # disk revision; utils/outside.ts: the revision-answering Git double and a git-requiring probe check);
                        # checks/engineChecks.test.ts: the engine's own lints as checks (the registry's four, a keystroke's reruns, `untracked`
                        # on a full event only and outside a repository, and a refresh request's rerun of the git and disk checks);
                        # checks/runnerCost.test.ts: what an event costs the runner, counted (`Runner.stats`, stored results examined) and never timed:
                        # an edit examines the same over 8 documents as over 64, an edit that moves the link targets examines what reads them, a `full` event grows with the bundle (so the counter can fail);
                        # checks/runnerOracle.test.ts (depth-aware): the runner against `utils/scanRunner.ts`, the scan it replaced, over seeded random events
                        # (edits, `full` events, refresh requests, documents that come and go, config changes) built into two engines (`EngineExtra.runner`), and the cases the fuzz does not reach
                        # (a reference a document cites moving, a refused read that comes back, the order of findings of one code, an edit while a check runs);
                        # checks/runnerOracleSet.test.ts (depth-aware): the same comparison over two roots that events validate in turn, a config changed to any projection and a profile swapped (a changed registry);
                        # checks/runnerFresh.test.ts (depth-aware): after each random event (some interrupted or refused half way) the report and `Runner.stats().held` are those of
                        # a new engine over the same config and text, which states no rule about what a result depends on;
                        # checks/readded.test.ts: a document removed and added back with other text reruns its checks and keeps none of the old findings (the graph's `nodeId` names a name and key, so the runner's id-keyed watches must not outlive the document);
                        # checks/{runner,brokenLinks,provenance,registry}.test.ts: which checks an event reran (`EventOutcome.checkRuns`, over fixture
                        # checks from utils/checks.ts), a code set to `off`, a failed run, a planned check, and `broken-links` as a check
                        # at parity with `runSet` and over a bundle of every kind of finding the rule gives; provenance.test.ts: the two `generated-at-drift` checks (a keystroke
                        # skips the git one, which requires git, and keeps its result for the files it did not edit and withholds it for the edited one; outside git tier 1 still reports), over utils/provenance.ts's committed-tree doubles
                        # checks/softwareProjectFixtures.test.ts and checks/presetsLint.test.ts: the lints core defines over the software-project
                        # profile's fixture bundles (read in place from packages/profiles/__test__/fixtures, never written; the engine's
                        # own lints switched off with `ENGINE_LINT_CHECKS`) and over its docs presets; utils/profileFixtures.ts: `runOnDisk`
                        # checks/runner.test.ts also pins the runner's totality over a hostile check (a throw, a non-Effect, a Promise, a malformed success,
                        # a failure with no text form: each one finding naming the check, the other checks still report; utils/checks.ts's `hostile`);
                        # checks/profileText.test.ts: a profile check's message and failure text come out one plain line, a built-in's is untouched
                        # (utils/profiles.ts's `hostileBuiltin`)
                        # checks/coreFamily.test.ts: a fixture check of the `markdown/<alias>` family through the whole report path (its source, count and
                        # exit code, `[lint.markdown]`, a plugin's code of the same local name, a failure on every document folded to one)
                        # checks/shape.test.ts: the `shape` check (each code at its range and message, severity, `shape = false`, a plugin kept off,
                        # a mounted bundle's own shapes, a typo in a shape table, what a change reruns it for; fixtures/shapes.ts)
                        # checks/suppressions.test.ts and engine/paritySuppressions.int.test.ts: the `okfit-disable` comments, on both tiers and over a bundle
                        # checks/markdown.test.ts: the registered `markdown` check: the files it runs for, what an edit reruns, its status; engine/parityMarkdown.int.test.ts holds its
                        # report to markdownlint's findings (`fixtures/json/markdownlint-findings.json`, made once by markdownlint-cli2: `fixtures/engine/markdown.ts` says how);
                        # checks/markdownSettings.test.ts: `Facts.MarkdownSettings` through a probe: what each file reads, which files an edit reruns, its release;
                        # checks/fileLevels.test.ts: which documents an edit of `[lint]` or `[overrides]` reruns, on both tiers (counted: only those whose
                        # levels it changes, none when it changes none, a document that stops being a concept, a finding about another file), and the
                        # release of the `levels` facts (after interrupted and refused runs too);
                        # checks/overrides.test.ts: `[overrides.<id>]` through the runner (`files`, `kinds`, both, id order, a finding about no file, a mounted bundle's own),
                        # what an edit of an override or of a file's kind reruns, and `override-unmatched`
  plugins/             # plugins/load.test.ts: `loadPlugin` over definitions made in the test (what a check may be, a hostile `checks`); plugins/resolver.test.ts: `PluginResolver` over
                        # files and installed packages in a temporary directory (where a module may be, a package's entry and version, the import, what is kept); plugins/loadCache.test.ts;
                        # plugins/compose.test.ts and plugins/gate.test.ts: the two pure rules (what a profile and plugins give together, and where a plugin may run);
                        # plugins/configured.test.ts: what a project that declares plugins resolves to and reports, over real files, and what a config for an older okfit is told (utils/plugins.ts: `pluginModule`, `installedPlugin`, `conceptText`, `pluginProject`, `mountedPluginProject`);
                        # plugins/pluginCache.test.ts: which cached copy counts, and the resolver over `node_modules` and the cache; plugins/install.test.ts: `installPlugins` against a registry on localhost (utils/registry.ts), each refusal and limit, `--force`, a changed registry, a plugin that would end the process, and that the project's `.npmrc` is not read; plugins/tar.test.ts: what an archive may hold (`unpack`);
                        # plugins/ruleModule.test.ts: a `[markdown.custom_rules.<id>]` module under the same gate (utils/ruleModules.ts)
                        # plugins/builtins.test.ts: the built-in side of PluginResolver over test built-ins, the unknown-profile warning's name cleaned, and `okfitPlugin` through the one loader (utils/profiles.ts: `fixtureBuiltin`, `resolverOver`, `testPlugins`,
                        # `resolvedProfile`, `givenProfile` for a LoadedProfile written by hand; `softwareProject`, which resolves the loaded profile once per test: two calls are two loaded profiles; `softwareProjectConfig` and
                        # `softwareProjectLayout`, what it contributes to a config and to `okfit init`); plugins/builtinBroken.test.ts: `okfitPlugin` with one field broken is refused;
                        # plugins/severities.test.ts: a plugin's default severity through the runner and `describeChecks` (an `off` code neither runs nor reports until the config sets a level);
                        # config/profileProse.test.ts: which strings a profile wrote and the file did not override (utils/profiles.ts's `hostileProseBuiltin`);
                        # checks/referencedConcepts.test.ts: `Facts.ReferencedConcepts` and `publication-drift` for a source in another bundle, over a folder engine
  config/              # config/anchor.ts, config/layer.ts, config/resolve.ts; config/shapeLayers.test.ts: a type's `shape` across a profile,
                        # the project file and the local file (`false`, then a table, starts from nothing)
  context/             # context/run.ts
  engine/              # engine/plugins.test.ts: a local TypeScript plugin and an installed one through the engine, and an edit of the module while it lives; engine/pluginReloads.test.ts: which folders an edited module resolves again;
                        # engine/{configFiles,given,bundleLayer,bundleStep,folders,folderStaging,folderValidate,render,run}.test.ts
                        # (bundleStep.test.ts: a bundle driven as a document session, through `dispatch`: buffers, disk changes,
                        # supersession, interruption, `configPath`, and the `migrationTarget` report and `planMigration`)
                        # (engine/reportFacts.test.ts: the facts a `RunResult` is assembled from, `legacyKeys`, `profileDiagnostics` and
                        # `signals`, hold after a full event, and a prose keystroke moves none of them);
                        # (engine/signalFacts.test.ts: a concept's trust signal is a fact of its own: an edit recomputes the edited concept's
                        # signal only and hashes nothing for the others (a counting `Digest`), an edit that leaves the signal cuts off, a removed
                        # or renamed document and a bundle whose folder is removed release their members, two bundles keep theirs apart, and over a concept
                        # bound to the real digest of its bytes (utils/signals.ts: `boundTo`) a stale digest, a changed `[actors].humans`, an
                        # unhashable value and `ownParse` are covered);
                        # a test that needs no config on disk gives the engine its bundle with `givenBundle(inputsAt())` (utils/engine.ts) and builds `makeGivenEngine`;
                        # one about discovery builds `makeEngineWith` over the test app directories (utils/folders.ts: `foldersPlatform`);
                        # (engine/failureSite.test.ts: a `Failed` folder's `site` for each phase and each error that reaches it, the path
                        # of every member of `FolderError`, and the text a front end shows);
                        # (folderStaging.test.ts: a resolution stages its config reads and records them only once its outcome
                        # is known);
                        # engine/documents.test.ts pins the documents in the graph (a full event commits every file, an edit-tier
                        # event reparses only the edited one, the root index's okf_version flips computationBody, a refused read
                        # keeps its place and comes back, a deleted file is released);
                        # engine/outline.test.ts: the outline facts (`Facts.Outline`, `Facts.OutlineShape`): a prose or offset-only edit reruns no
                        # reader of the shape, a new list does;
                        # engine/markdown.test.ts: `Facts.Markdown`: what it holds for every kind of file, a file nested too deeply and a refused
                        # read, its equality by text (an `okf_version` edit reruns its reader for the root index only) and its release;
                        # engine/prose.test.ts: `Facts.Prose` (its readers, what an edit rebuilds) and `shape-section-words` in a run;
                        # engine/style.test.ts: what a writing style costs: no prose is built with none selected, nor for a file outside the bundles;
                        # engine/shapes.test.ts: `Facts.Shapes`: a shape edit moves it and no `TypeRules` reader, so its readers rerun for every
                        # document, and an unrelated or equal config edit reruns none; it moves `Facts.Scaffolds` only when a derived body changes;
                        # engine/parity.int.test.ts pins the engine's validate report to runSet's, with stored reports that raise every lint code (`SHAPES_TREE` has its own, `fixtures/json/engine-parity-shapes.json`, and so do the overrides, `engine-parity-overrides.json`, a project with plugins, `engine-parity-plugins.json`, and a bundle that selects `plain`, `engine-parity-style.json`)
                        # engine/parityRepository.int.test.ts smoke-tests this repository's own bundle (no conformance error, at least one concept); it is in `OKF_TESTS`, so only the `okf` tier runs it
                        # (fixtures/engine/codes.ts: the trees, and UNCOVERED_CODES for those a fixture cannot raise; the coverage test
                        # fails when a code is in no stored report; `OKFIT_WRITE_SNAPSHOT=1` rewrites them, only ever once per slice);
                        # engine/run.test.ts
                        # pins the folder run recipe (resolveFolderSet, runEntries) to runSet, in value and in failure,
                        # and openDocuments (the call's documents as open buffers: the path errors of provideDocuments, nothing
                        # dispatched on failure or for an empty list, the run reads the buffer)
  external/            # external/ExternalReferences.ts
  init/                # init/scaffold.ts
  fixes/               # fixes/plan.test.ts: the rounds of `planFixes` over fake checks; fixes/fixesIn.test.ts: `Engine.fixesIn` and `Engine.fixes`, and what
                       # is admitted of a profile's fix; fixes/apply.test.ts: `applyFixes` over an engine and memfs (CRLF, BOM, links, a changed
                       # file, a failed write). `utils/fixes.ts` has the profile whose check gives any fix
  cited/               # the files a concept cites: digest.test.ts (one file), record.test.ts (what each writer records and leaves out, private checkouts),
                       # check.test.ts (`resource-changed`, on `full` events only), signal.test.ts (the `cited` states, the picker, the trust summary); all over utils/cited.ts
  migrate/             # migrate/characterization.test.ts pins today's root-fallback reading and report sources
                        # migrate/{findings,fix}.test.ts: the report and the two safe fixes
                        # (phase 4; Tasks 3, 5, 6, 8 flip the marked lines)
  overlay/             # overlay/{layer,documents}.ts
  session/             # session/{concept,diff,range}.ts
  render/              # render/{context,exit,json,sort,sync}.ts (context.ts and sync.ts
                        # cover only the envelope halves this package owns); render/source.test.ts: the report's `source` is an open
                        # string whose description names every known value
  sync/                # sync/{generated,index,log,write}.ts, sync/run.ts
  validate/            # validate/run.ts; validate/spans.test.ts pins the validate path's spans with the kit's
                        # `SpanCapture` (`@effected/plugin/testing`); never hand-write a capturing tracer. A test that must land an
                        # interruption inside a span's `end` forks the program inside `SpanCapture.run(effect, { onEnd })` and
                        # interrupts that fiber from `onEnd` (engine/validateSpan.test.ts's `interruptedAt`);
                        # validate/neededBundles.test.ts pins which bundles a selection needs, validate/runSetReads.test.ts
                        # that runSet reads each of those once and no other, validate/loadEach.test.ts the load that answers
                        # per bundle
  verify/              # verify/{locate,splice}.ts; verify/currency.test.ts pins today's verify-then-sync
                        # sequence (generated.at lands after the verification; Tasks 2, 5, 7 flip marked lines)
  utils/               # Shared mocks, helpers, and type utilities (lints.ts: lintResources, lintSurfaces, lintUntrackedResources and
                        # lintReferences, the bodies of the engine's lint checks run over a whole hand-made bundle; engine.ts's lintOfSeed: the
                        # engine's lint findings for a project seed; testDepth.ts: testDepth(), `sample` or `full` from
                        # `OKFIT_TEST_DEPTH`, which the root vitest config sets from the tier; git.ts: `git(cwd, args)`, raw git
                        # for a test's set-up under the kit's strict `GitFixture.envOver`, initRepo, commit, withDir;
                        # platform.ts: TestPlatform =
                        # NodeServices.layer + NodeCrypto.layerDigest, since NodeServices carries no crypto;
                        # engine.ts, folders.ts, folderValidate.ts and parity.ts build engines and reports;
                        # configFiles.ts: makeReadingFiles, a config-files component whose read stages one file and applies
                        # it as a resolution would, and watchedVolume, which counts reads of a file)
  fixtures/            # Static test data and fixture files (bundles.ts: the in-memory v0.3, v0.2,
                        # undeclared and one-defect ERROR_PROJECTS seeds; mount with utils/bundle.ts's mountProject;
                        # folders.ts, folderValidate.ts and engine/ hold the folder and set trees;
                        # json/engine-parity-*.json are the stored reports parity.int.test.ts compares)
  *.test.ts            # Package-level tests (fixtures.test.ts pins what each seed means; boundaries.test.ts (it also reads
                        # the built `dist/prod/npm/pkg/index.d.ts`, so `pnpm build` first), errors.test.ts,
                        # platform.test.ts, smoke.test.ts)
```

There is no `e2e/` or `integration/` tier here: `@okfit/engine` exposes a
library barrel, never a bin, so its own tests never spawn a child process.
End-to-end coverage of the assembled program lives in `@okfit/cli`'s and
`@okfit/mcp`'s own `__test__/e2e` suites, against the real built bins.

## Rules

- **A tag comes from the file, not its name.** A `*.e2e.test.ts` or
  `*.int.test.ts` file starts with a `@module-tag e2e` or `@module-tag int`
  comment. Without it the tests fall back to the fifteen-second timeout and, for
  e2e, lose the CI retries. Keep the suffix and the comment in step.
- **Real git runs in the kit's isolated environment.** A test sets git up through
  `utils/git.ts`'s `git` helper (`GitFixture.envOver(process.env, { strict: true })`), never
  by building `GIT_CONFIG_GLOBAL` and its neighbours by hand, so no test reads the
  developer's own git config. A suite that runs the code under test against real git
  puts `GitFixture.layer` (from `@effected/git/testing`) beside `Git.layer`. The two
  `sync/run.test.ts` tests that export `GIT_DIR` keep the host's environment on
  purpose (`liveHostEnv`, `Git.layer` alone), because honouring an exported `GIT_DIR`
  is their subject. A test whose subject is one git config scope layers only that
  variable over the kit's environment.
- **A depth-aware test is named in `lib/scripts/test-tiers.ts`.** It reads its
  depth through `utils/testDepth.ts`, runs at sample depth on every pull request and at
  full depth in the `release` tier and locally. Add the file to `DEPTH_AWARE_TESTS`
  (see `tooling:decisions/test-tiers`). Today that is the runner's three fuzzes,
  `checks/runnerOracle.test.ts`, `checks/runnerOracleSet.test.ts` and `checks/runnerFresh.test.ts`; the fact graph's own
  loop fuzz moved to `@effected/facts` with the graph.
- **`boundaries.test.ts` reads built output, so it is named in
  `lib/scripts/test-builds.ts`.** The `fast` tier builds `@okfit/engine` for it. A
  new non-e2e test that builds a path to `dist/prod` from `import.meta` (itself or through
  a module it imports) is added to `FAST_BUILD_READS` there, or a test in `@okfit/plugin`
  fails.
- **`utils/` and `fixtures/` are excluded from the project's `include`.** Put shared
  mocks, test helpers, builder functions, and type utilities in `utils/`. Put
  static data (fixture bundles, sample config files) in `fixtures/`.
- **Never put test files in `src/`.** All tests belong in `__test__/`.
- **Never inline large test data in test files.** Extract it to `fixtures/`.
- **Never define shared mocks or helper functions in test files.** Extract
  them to `utils/` so other tests can reuse them.
- **`@effect/vitest` throughout; `expect` is banned (K-42).** Use `it`,
  `it.effect`, `describe`, and `assert` from `@effect/vitest`, never `expect`
  from plain `vitest`.
- **`boundaries.test.ts`'s `process`/`node:process` scan allowlists no file
  at all.** Unlike `@okfit/cli`'s and `@okfit/lsp`'s own
  `SourceBoundary`-based scans (`@effected/workspaces/testing`), which
  allowlist `bin.ts`, `main.ts`, `commands/*`, and a handful of other files,
  this package's scan runs both the `"process"` and `"node:process"` rules
  with no `allow` list and fails on any file under `engine/src` that reads
  `process` -- whether as a bare `process.x` reference or as a
  `node:process`/`process` module import -- since the `"process"` rule alone
  does not catch the latter. `src/version.ts` needs no entry:
  `SourceBoundary`'s `process` rule exempts `process.env.__PACKAGE_VERSION__`
  unconditionally, since the bundler replaces it with a string literal at
  build time (K-32), the same carve-out cli and mcp document for their own
  `version.ts`. Do not widen it -- a real `process` read belongs in a
  front end, never in the shared engine. The K-9 check (no `App`/`AppStore`/`AppCache` imported from
  `@effected/app`; `AppConfig` is allowed, `config/layer.ts` uses it) is a
  second `SourceBoundary` rule in the same file, `{ forbidImportedNames:
  { from: "@effected/app", names: [...] } }`. The lexer does not see a name
  taken from a dynamic `import()`/`require()` or a computed member
  (`m["App"]`); the retired regex scanner missed those too. A default
  import is forbidden only by listing `"default"` in `names`.

## Provenance

`provenance/` holds the suites of `src/provenance/`: `Derivation`, `Canonical`, `Digest`, `GitHistory`, `Provenance`, `ProvenanceChecks`, `RepositoryGit` and `Trust`, the two that read this repository's own bundle (`CanonicalBundle`, `DigestBundle`), and the `*.int.test.ts` files that run real git. Their helpers are `utils/derivation.ts`, `utils/historyRepo.ts`, `utils/provenanceChecks.ts` and `utils/spawnTrace.ts`.

- **`__test__/utils/historyRepo.ts` is shared by the provenance integration suites.** It replays
  `fixtures/history.ts` into a temporary repository through `@effected/commands`' `Run.collect`.
- **`__test__/fixtures/history.ts` is shared by both categories on purpose**
  (P-50): the unit suites script `GitHistory.layerTest` and `Git.layerTest`
  from `F4_ENTRIES`/`F4_TEXTS` through `utils/derivation.ts`, and the
  integration builder replays `F4_STEPS`, so the two can never disagree about
  the history. It imports nothing from `src/`.
- **The unit tests of `provenance/` never spawn a process (P-32).** They provide
  `GitHistory.layerTest(...)` and `@effected/git`'s `Git.layerTest(...)`;
  both DIE on an unscripted call, so a missing stub is a defect, not a pass.
  Only an `*.int.test.ts` of `provenance/` runs real `git`.
- **Integration repositories are hermetic (P-33, P-34).** One temp repository
  per `describe`, built in `beforeAll` and removed in `afterAll`, read-only in
  tests; every git command runs with `GIT_CONFIG_GLOBAL=/dev/null`,
  `GIT_CONFIG_NOSYSTEM=1`, `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, repo-local
  `user.name`/`user.email`, `commit.gpgsign=false`, and pinned
  `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE`; temp directories are
  `realpath`-resolved before comparison with `Git.repoRoot`.
- **The hermetic envelope now covers the system under test too (decision
  57, amends P-34).** `packages/engine/vitest.setup.ts` sets `GIT_CONFIG_GLOBAL=/dev/null`
  and `GIT_CONFIG_NOSYSTEM=1` on `process.env` for this package's whole
  Vitest project before any test file runs, so `GitHistory.layer` and
  `@effected/git`'s `Git.layer` — which inherit the ambient environment,
  unlike the fixture builder's own explicit per-call env — never read the
  host's `~/.gitconfig` or a machine-wide system config either. The root
  `vitest.config.ts` names it as this project's `setupFiles`; not under `src/` (P-16 is about
  `src/`'s own reads, not the test harness).
