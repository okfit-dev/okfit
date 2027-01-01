# @okfit/cli

The `okfit` bin: `okfit validate`, `okfit init`, `okfit context`,
`okfit verify`, and `okfit sync` -- the full list is
`tooling:interfaces/cli-commands`'s to keep, not counted here. Built on
`effect/cli` for the command tree, flags, and help;
`@effected/cli-kit` for output and failure rendering. This package is a
presentation shell over `@okfit/engine`: config discovery and the
validate/verify/sync/init/context programs live there, not here -- see
`tooling:decisions/engine-front-end-split`.
`--bundle`, `--no-local` and the per-command behaviour over several bundles are in
`tooling:interfaces/cli-commands`; why a command with no target acts on every bundle it
may act on is `tooling:decisions/cli-acts-on-every-writable-bundle`.

`okfit context` prints the same orientation data (project root, bundle
root, config path, profile, vocabulary, and the engine's `checks` with each
one's status, the `config_states`, the `plugins` with their states, the `codes`, and each type's `origin`, `plugin` and `scaffold`, and the checkout another project declares around this one)
without loading the bundle — cheap
enough for a Claude Code hook to call on every session and every in-bundle
write. With `--type` it prints only the named types, in full, and skips the checkout, GitHub and secret-scanner work.

Config loading has two branches (K-10/K-57), chosen once per invocation in
`@okfit/engine`'s `config/layer.ts#buildConfigLayer`, both built as one
`AppConfig.layer` call (`@effected/app`) rather than a hand-assembled
resolver chain:

- **`--config <file>` given:** the path is statted first (`FileSystem.exists`,
  before any layer is built — K-1), then `AppConfig.layer` is built with
  `resolvers: [ConfigResolver.explicitPath(path)]` and `xdg: false`. No
  upward walk, no XDG probe, no `systemEtc` tier. The one exception is
  `load_plugins`: `readProjectConfigFile` (`config/resolve.ts`) still reads the user,
  native and system tiers through `machineConfigLayer` to find a `false` there
  (`pluginsRefusedBy`, which keeps plugins off; an old `[profiles] allow_code = false` counts too), plugins declared
  there (`pluginsIgnoredIn`) and old forms (`replacedIn`), which it only reports, and reads nothing else from them. The system tier is always the real `/etc`:
  never add a flag or variable that sets the engine's `systemConfigDir`. A file there that does not parse fails the run, as it does without
  the flag.
- **No `--config`:** `AppConfig.layer` with
  `resolvers: [ConfigResolver.upwardWalk({ filenames: [".okfit.toml",
  "okfit.toml", ".config/okfit.toml"], cwd, stopAtMarker: [".git"], name: "project" })]` (C-1/C-2,
  ascending to the repository root, or to the filesystem root outside a repository) plus its own `systemEtc` tier (C-5,
  `/etc/okfit/config.toml`, Linux and macOS only) and its default `xdg`/
  `native` tiers (C-4) — personal defaults at
  `$XDG_CONFIG_HOME/okfit/config.toml`, then the native probe.

Every command runs over the project's bundle set (`okfit.local.toml` merged over the project config; `--no-local`
skips it), on every present bundle by default and on one with `--bundle <name>`. A project with one bundle prints what
it always printed (pinned by `__test__/e2e/single-bundle-output.snapshot.json`); the JSON envelopes only gain keys
(`bundles`, `config_sources`, `checkouts` on `context` only when the config declares some, `bundle`, `cross_edges`, `by_bundle`). Writes go through the engine's access guard: a run
over every bundle skips a read-only one with a note on stderr, a run that names one (or a file in it) is refused, exit
`64`, as are an unknown `--bundle` and a bundle set that cannot exist. `mv` acts on the one bundle its target lies in and rewrites the references to it in the other writable ones; `new` makes its concept in the one bundle `--bundle` names, else the project's own, else the only present one (`creatingBundle`); `sync --publication <id>` finds the bundle that holds the id as a
Publication (`publicationHolder`: one holder is used, several are a usage error naming them and asking for `--bundle`,
a read-only holder is refused unless `--dry-run`) and passes the set, so a `<name>:<path>` source is stamped from its own bundle. An id several bundles hold needs `--bundle` wherever it is a target. `validate --fix`
fixes every bundle in its scope, each through `applyMigrationFixes`; it takes the several-bundle form (`by_bundle`) by how
many present bundles the run acts on, so a present bundle that did not load (a checkout whose git config okfit will not run
git under) is a `failed` entry there (exit_code 2) instead of the run becoming a one-bundle run. The scope is first computed from the positional
targets (`targetScopes` in `internal/bundle-set.ts`): a bundle that holds none of them is not fixed and gets no note; with
no target every bundle that loaded is in scope. Of those, a read-only one is skipped with its `printSkipped` note and is
still validated, except under `--dry-run`, which plans every in-scope bundle, read-only ones included, with no note (the
engine's guard allows a dry run, as `verify --dry-run` does). When targets were given and every bundle that holds one is
read-only (and it is not a dry run) the run is a usage error (64) before any write, as `--bundle <read-only> --fix` is. One
bundle's write failure is rendered by `internal/report-failure.ts` under its heading on stderr and the others go on; the
process exits with the highest code. After any attempted write (a bundle that wrote, or one whose write failed, which may
have written files first) the bundles are validated again, so the report is post-fix. With one bundle to fix it is the
one-bundle run it always was (a bare `Fixed ...` line, today's four `fixes` keys). With several, the fix summary is one
line that carries the bundle's heading (`bundle okf (okf): Fixed 1 finding(s) in 1 file(s)`, then the indented detail
lines), since the report prints the bare heading again. JSON `fixes` then gains `by_bundle`: one entry per bundle the run
covered for fixing, in set order, each with its own four keys and, when it applies, `failed: { message, exit_code,
written }` (the message cleaned by `oneLine`; `written` the files the typed `MigrationWriteError` says were written before
the failure, nothing is rolled back) or `skipped: "read-only"`. `by_bundle` is authoritative: the top-level `applied` and
`refused` are the concatenation over the bundles that were fixed with each item carrying `bundle`, and the top-level
`drifts` is empty (an id is bare, so only an entry's own `drifts` says whose it is). The envelope's own `exit_code` stays
the report's `0 | 1 | 2`; the process exit is the highest of any bundle. `validate --document` overlays the bundle
`documentBundle` chooses and still runs over every selected bundle; `--bundle X` with `X` declared but not mounted is a
usage error naming it (only a project with no bundle at all keeps the project root as the overlay). `query browse` opens one browser over every present acting bundle (read-only ones too, it only reads): with one it is the browser it always was; with several the rows are grouped under `bundleHeading` and a row's key is its bundle and id (`rowKey` in `query-browser-state.ts`), the detail header names the bundle, and a neighbour in another bundle is read from the set graph (`neighborsInSet`) and labelled `<bundle>: <id>`. Every present bundle is browsed, so a neighbour is always selectable (the state machine still refuses a target with no row, defensively). Not-mounted and invalid bundles are lines on stdout (`printUnavailable`). The set graph loads all bundles or none, so when it fails `readableBundles` probes each bundle: the ones that load are browsed, each one that does not is a `note: could not read bundle "<name>"` line on stderr before the screen opens (`printUnreadable`), and when none loads the failure is the one it always was (the engine is unchanged). `sync --publication <id>` resolves a publication's render sources only inside the holder bundle (known gap: a source in another bundle fails as not found; the engine is unchanged in this piece). Bare `verify`, batch
`verify` (`--all`, `--type`) and `stale --verify` act on every present bundle they may write (`actingBundles`), each
through the engine's one-bundle writer: the engine's `planVerifySet` says per bundle who the user is and whether it
refuses them, a refused bundle is a line (and its exit code), never a stop, and `commands/verify-set.ts` holds the shared
flow (`planFor`, `verifyPicked`, `verifyBatched`). With one acting bundle they behave exactly as before, so a writer's
failure is the program's failure; with several, `internal/per-bundle.ts` heads each bundle's *result* on stdout and keeps
going after one fails. Stdout is for results: a bundle refused by the plan or skipped as read-only is ONE line on stderr
(`refusalLine`, `printSkipped`) and nothing on stdout; a writer that failed after the plan accepted the bundle prints its
heading and its failure on stderr (`perBundle` hands `onFailure` the heading). The process exits with the highest code of
any bundle (`CliExit` keeps the maximum). `planFor` for one bundle loads once, so an identity or load failure is that
typed failure; the read-only guard (`assertWritable`, skipped under `--dry-run`) then refuses BEFORE a picker opens, for a
`--bundle`-named or lone read-only bundle (`64`); the batch paths keep `64` for a named read-only bundle and skip an
unnamed one. `stale --verify` over a set with no readable bundle is the `actingBundles` usage error, as before.
A run that acts on one bundle prints no not-mounted or invalid line for the set's other bundles (as before several bundles
existed), and bare `verify` decides interactivity before printing anything, so a non-interactive run is the 64 alone; with
several acting bundles `printUnavailable` prints them on stdout (text output only). `verify --type <T>` over several bundles
skips (`declaringBundles` in `verify-set.ts`) a bundle whose config does not declare `T` with `note: skipped bundle "<name>":
type "<T>" is not declared` on stderr and no JSON envelope, acts on the rest, and is a usage error (64) only when none
declares it; one bundle or `--bundle` keeps the engine's message and 64.
JSON: one present bundle is today's bare object (no `bundle` key), several are an array of batch envelopes in plan
order, each with `bundle`; a not-mounted bundle is absent from the JSON (it is a human-mode line only); a several-bundle
JSON run prints once, at the end. A writer failure after the plan is a refused envelope and the bundle's own `exit_code`, with reason `"unreadable"` when the
bundle could not be loaded and `"failed"` (the envelope's own literal) when its write failed (the engine's
`writerFailureReason`); its message is `failureMessage` (the kit's `ErrorText.describe`, cleaned), the one builder
`validate --fix`'s `by_bundle.failed.message` uses too. Failure text that
can carry untrusted data goes through `oneLine` in `renderFailure`/`printSkipped`; the engine's `failureExitCode` is the
one exit-code reader. Every helper here that leads to a write takes a
required `entry` (as the engine's own options do). `validate` runs on the engine's folder recipe (`makeEngine`, `resolveFolderSet`, `runEntries`: one scoped engine and one resolution of the folder per run, `--fix`'s re-run included; a `--document` is checked and handed to that engine as an open buffer by the engine's `openDocuments`, in one `DocumentOpened` event that validates nothing), so `config-local-tracked`, `private-concept-named` and `checkout-unsettled` come from the engine's set step; the other commands still call `resolveSet` and `runSet`.

Exit codes: `0` clean, `1` lint/profile errors, `2` conformance errors, `3`
infrastructure failure, `64` usage error, `130` interrupt. See `README.md`
for the full table and the JSON envelope.

To run the built bin by hand, after `pnpm build`: `node packages/cli/dist/prod/npm/pkg/bin/okfit.js <args>`. It is bundled, so it needs nothing else.

Global audience flags (`--audience <human|agent|ci>`, `--human`, `--agent`,
`--ci`, env `OKFIT_AUDIENCE`; more than one is exit `64`) are valid on every
subcommand. The audience shapes output and gates prompting; it never
refuses a command. Prompts (the `okfit verify` picker, the `okfit init`
wizard) run only when interactive and are loaded lazily (`ink`/`react`);
cancelling is exit `130` with nothing written. `render/human.ts`'s `line`
and `human` take `{ paint }` (the kit's `SeverityPaint`), not `{ color }`.

## Layout

```text
src/
  bin.ts               -- the shebang entry point: imports and calls main(), nothing else
  main.ts               -- the assembled program: resolves Now, provides the engine's configServicesLayer and
                            the version formatter (env.formatter), runs on @effected/cli-kit's
                            CliRuntime.main (env wiring, audienceEnvVar OKFIT_AUDIENCE, and
                            `distribution`, which provides CurrentDistribution) via CliAudience.run
  index.ts               -- CLI_VERSION alone (__test__/index.test.ts pins it): the interface is the command line and
                             its JSON output, whose schemas are the engine's
  version.ts              -- CLI_VERSION, read from process.env.__PACKAGE_VERSION__ (K-32), a
                              build-time constant the bundler injects -- never a package.json
                              import, which would report engine's version for anything that
                              moved there. `okfit --version` prints it beside ENGINE_VERSION
                              (from @okfit/engine) and OKF_SPEC_VERSION, then `via <name>
                              <version>` at the end when main() was given a distribution
                              (CliRuntime.main's `distribution` option appends it); the engine and
                              OKF numbers are the ones a reader compares
                              (tooling:decisions/comparable-version)
  errors.ts                -- renderFailure and its private helpers only; the typed error
                              classes themselves (ConfigPathNotFoundError,
                              InitOverwriteError, ConfigMalformedError,
                              VerifyConceptNotFoundError,
                              VerifyUnsupportedFrontmatterError) live in @okfit/engine now
  commands/
    root.ts               -- rootCommand: subcommands and the shared audience flags
                              (--audience, --human, --agent, --ci), no handler
    validate.ts            -- validateCommand: flags/argument, the full handler; --target/--fix/--only/--dry-run
                              (engine's applyMigrationFixes; only "0.3" accepted, usage refusals are ValidateUsageError, exit 64)
    init.ts                 -- initCommand: flags/argument, the full handler
    context.ts                -- contextCommand: flags/argument, the full handler
    verify.ts                  -- verifyCommand: flags/argument, the full handler
    verify-picker.ts            -- the interactive picker bare `okfit verify` opens, drawn from a VerifySetPlan (engine's
                                    planVerifySet): one MultiSelect row per candidate (key = the concept id, scoped by its
                                    section's `id`, the bundle's name, so the same id in two bundles is two rows), a section
                                    per type under a `group` heading per Ready bundle (none for one Ready bundle and no
                                    Refused one); a Refused bundle is a footer line (render/verify.ts#refusalLine), never a
                                    row; a Confirm whose `detail` lines name each bundle written, with one promote-drafts
                                    toggle; resolves PickedConcepts (the bundles with a selection). The kit reports what it drew:
                                    `onFooterDrawn` gives the footer lines shown, and the refusals past them are printed to stderr
                                    when the list closes (resolved, cancelled or interrupted; every refusal when no frame was
                                    committed, as when the prompt fails NotInteractive); the confirm's per-bundle summary is
                                    `detail` with `requireDetail: true`, so when a short terminal cuts it the kit scrolls it (`u`/`d`)
                                    and yes is unavailable until its last line has been drawn (enter answers no); okfit prints no
                                    summary line anywhere and keeps no `onDetailDrawn` state. okfit restates no part of the kit's footer
                                    rule. With no footer line and no drifted row it mounts the kit's stock MultiSelect.screen
                                    (no `height`)
    verify-set.ts               -- planFor (the plan a no-target run draws from: a lone bundle is planned as a dry run and its typed
                                    failure surfaces as it always did), verifyPicked (pick, then runVerifyIds per picked bundle through
                                    perBundle with `shown`, the file texts of that bundle's rows, refusal codes set here), verifyBatched (--all/--type: one runVerifyBatch per Ready bundle,
                                    a refusal skipped with refusalLine and its code, JSON array for several bundles)
    verify-preview.tsx          -- previewScreen: the kit's MultiSelect.screen with `footer` (refusals, then empty bundles) and,
                                    when a row is drifted, an `aside` drawing the highlighted row's diff (Preview: DocView over
                                    the patch, or why there is no baseline; the diff REVEALS: `Doc.diffText` writes each bidi, invisible, TAG, line-separator and control character as a `<U+XXXX>` marker painted as a warning, so a tampered line and the original never read alike; `escapes: "reveal"` also marks an escape sequence's control character and the kit marks a non-ASCII space look-alike and a lone CR; `hunksOf` splits at LF only, strips the patch's final break as `\n` alone (never `\r?\n`: the kit drops one trailing CR unseen, so the CR of a CRLF end must stay on the line) and cleans nothing) with `height: "fill"` (the list and the
                                    pane take every line the terminal has left; the footer-only list uses it too). The kit draws the
                                    highlighted row's detail line directly under the list, above an under-the-list pane. The previews of
                                    every Ready bundle are read before the first frame, since a lazy
                                    load needs live plumbing the screen does not have; loaded through CliUi.lazy so React/Ink
                                    load only when it mounts; the only .tsx module (tsconfig sets jsx react-jsx)
    sync.ts                     -- syncCommand: flags/argument, the full handler
    sync-confirm.ts             -- syncWithConfirm: the interactive plan-and-confirm; carries the clock warning on the screen
    mv.ts                        -- mvCommand: moves a concept and rewrites every reference, in other writable bundles too (engine's runMove)
    new.ts                       -- newCommand: makes one concept through its type's scaffold (engine's runNew); the bundle comes from creatingBundle
    markdown.ts                  -- markdownCommand with markdownImportCommand beneath it (`markdown import <path>`): prints the engine's importMarkdownlint, writes nothing
    style.ts                     -- styleCommand (`okfit style [name]`): the engine's styleEnvelope over the bundle `okfit context` describes (describedBundle in internal/bundle-set.ts); --graph prints the book's graph alone, --check exits 1 for a wrong example and for a selected style that cannot be used; loads no bundle and writes nothing
    plugins.ts                   -- pluginsCommand with pluginsInstallCommand beneath it (`plugins install [name...]`) over the engine's installPlugins; the set is resolved under withoutPluginCode, so no plugin runs, and CheckoutLockLayer lets it take a dead install's lock; npmGlobalPrefix finds npm's global directory from `process`; no --bundle
    query.ts                     -- queryCommand (list/get/neighbors subcommands over @okfit/engine's ConceptQuery; browse over every acting bundle)
    bundles.ts                    -- bundlesCommand (the list) with bundlesAddCommand / bundlesMountCommand / bundlesUpdateCommand beneath it, over the
                                    engine's inspectCheckouts / mountCheckouts / updateCheckouts; MountLayer (MountPlumbing on Git,
                                    bound once, provided to this group only); mergeFresh (after a write: the set is resolved again and
                                    each checkout re-read, no network, so state and bundles are what is on disk now); no --bundle;
                                    the envelope's exit_code is the process exit; bundlesAddCommand (`bundles add <repo>`) validates the
                                    candidate set (engine's validateDeclaration, nothing written), writes the table (engine's declareCheckout:
                                    one lock, confined, atomic), then runs the `mount` path for that one checkout with `added`
                                    set; BundlesAddEnvelope is the --format json wrapper (the engine's BundlesEnvelope is strict); a
                                    write whose re-resolve fails is still reported (set_error, exit 64); a BundleSetConfigError prints
                                    a hint naming the clashing declarations; ProjectGitError is the engine's, exit 1 (its own marker)
  render/
    context.ts                  -- humanContext and humanContextTypes, the text of --type (human half; the envelope half is
                                    @okfit/engine's ContextEnvelope/contextEnvelope; prints a `check <id>: <status>`
                                    line per check that is not implemented, a `config rejected` line per rejected
                                    source and `checks: <n> implemented`; `profile source:`/`profile description:`,
                                    a `security:` block, a `codes:` block and a `scaffold:` line per type, every string through `oneLine`)
    human.ts                     -- Counts, line, human, humanDoc (the Doc form, with
                                    GitHub annotations), annotationDir, summary
    sync.ts                       -- humanSync (human half of @okfit/engine's SyncEnvelope), humanClockWarning (the one stderr line for
                                    SyncResult.clockBehind, #509)
    query.ts                       -- humanQueryList, queryListSummary, humanQueryGet, humanQueryNeighbors
    verify.ts                      -- VerifyLines, humanVerify / humanVerifyDoc / humanVerifyBatchDoc (human half
                                      of @okfit/engine's VerifyEnvelope; the Doc forms print via Doc.print),
                                      notCurrentReason (the next step a skip or left-out line names, per kind)
    move.ts                        -- MoveLines, humanMoveDoc (human half of @okfit/engine's MoveEnvelope)
    new.ts                         -- NewLines, humanNewDoc (human half of @okfit/engine's NewEnvelope; every value through oneLine)
    stale.ts                       -- humanStale / humanStaleDoc (ids link to their concept file), humanMalformed, staleSummary
    bundles.ts                     -- humanBundles (human half of @okfit/engine's BundlesEnvelope: a block per checkout, outcome
                                      line first after mount/update), REASON_WORDS (one phrase per reason, closed over the union)
    style.ts                       -- humanStyle, humanExamples: the engine's StyleEnvelope in lines
    plugins.ts                     -- PluginsInstallEnvelope, humanPluginsInstall (one line per package, state first)
    text.ts                        -- oneLine: text on one terminal line (Fmt.sanitize, each run of line breaks as one space, then
                                      UntrustedText.line in whitespace "preserve" mode: padded columns keep their spaces, uncapped);
                                      the verify-family refusals in errors.ts, the query browser and the verify preview's header (prose
                                      removes invisible characters; only the diff body reveals them)
  internal/
    bundle-flag.ts                -- bundleFlag (--bundle), noLocalFlag (--no-local), verboseFlag (--verbose): on every command
                                      that reads config
    bundle-set.ts                 -- the ONE path from flags to bundles: resolveSet (config with --no-local, the engine's
                                      bundle set, then selectSet: --bundle selection, which `validate` calls on the set the
                                      engine's folder recipe resolved), actingBundles (the bundles a command with no target
                                      acts on), holdingBundle (the one bundle a target lies in; --bundle must agree with a path
                                      argument; `tolerant`, for mv, passes over a bundle that cannot be read), publicationHolder (the bundle that holds a Publication id), documentBundle (the
                                      bundle a --document path belongs to), scopeSet / targetScopes (positional targets over
                                      several bundles), targetsAgree (--bundle X vs a target in another bundle),
                                      destinationStays (mv), creatingBundle (new), jsonBundles, printSkipped / printSources. Commands never re-derive any of it
    drained-teardown.ts           -- drainedTeardown: the `runMain` teardown of `main.ts`, which exits only when stdout and stderr have drained; `process.exit`
                                      alone cuts a report over 64 KB in a pipe on macOS and Windows
    strayRejections.ts            -- guardStrayRejections: `main` runs under the kit's `ProcessGuard`, for rejections only. Once `onPluginCode` was called a stray rejection is one line on
                                      stderr and the run goes on; before that it is okfit's bug and exits 1. An uncaught exception is left to Node
    report-set.ts                 -- reportOf / reportEnvelope: the findings, exit code and JSON envelope validate and lint share (the findings are narrowed to the targets, then a check failure every document shares is folded to one by the engine's `foldCheckFailures`)
    printJson.ts                  -- printJson: the one way a command prints its JSON document (the kit's `CliFormat.printJson` on one
                                      line, `escape: "invisible"`): a bidi, zero-width or other invisible character in a path, title or
                                      config value is written as `\uXXXX`, and parses back to the same value
    repository.ts                 -- askRepository, printRepository: the Markdown files outside every bundle that `lint` covers
                                      (`tooling:decisions/repository-scope`): which targets are theirs, their findings, their text; namingScope: the refusal of a target that is in neither
    lint-fixes.ts                 -- fixOutside: the same `--fix` over the files outside the bundles; fixLint: `lint --fix` over one bundle or a set (the engine's `applyFixes` per bundle, the text, the `lint_fixes` data); checkCodes: the `--code` refusal
    print-set.ts                  -- printSetText: validate/lint text over a set (a heading per bundle, one line for a mounted code repository's own, the set's own
                                      findings under `project`, one line per not-mounted bundle); one bundle prints as before
    format.ts                     -- Format: the --format human|json GlobalFlag.Setting, attached with
                                      Command.withGlobalFlags to the nine commands that have it (validate, context,
                                      lint, stale, mv, new, sync, verify, query list/get/neighbors), and withFormat, which
                                      hands a handler its value as input.format; graph keeps a local --format
    usageEnvelope.ts              -- usageEnvelope (the exit-64 JsonErrorEnvelope main.ts's renderUsageError prints
                                      for a parse-time usage error under --format json), plus the graph-only
                                      isGraphPath/wantsJson argv check (TODO spencerbeggs/effected#1435: effect
                                      4.1.6's flag registry rejects two settings sharing a flag name)
    migrationSummary.ts           -- summaryRefusals: the summary's refusals, none when the plan fails (#498)
    validate-usage.ts             -- ValidateUsageError (exit 64): a refused --target or --fix/--only/--dry-run combination
    init-usage.ts                 -- InitUsageError (64): --knowledge-repo / --add-bundle with a flag it cannot be combined with;
                                      InitAddBundleError (64): --add-bundle outside a knowledge repository, or on a bad name;
                                      InitNestedError (64): init below an existing project's config without --root;
                                      InitReadOnlyCheckoutError (64): init inside a checkout another project mounts read-only, without --root
    initWizard.ts                 -- initWizard (profile/bundle/config-location prompts via CliUi.prompt, run from
                                      the init handler before any write), checkBundleDir, InitBundleDirError (64)
    versionFormatter.ts            -- versionFormatter: the env.formatter override passed to CliRuntime.main,
                                       only formatVersion overridden; colour itself is @effected/cli-kit's
                                       own decision, read from the ambient ConfigProvider, never a
                                       process read this package performs
```

This tree names files and their headline exports, not every symbol a file
exports -- it is a map, not a substitute for reading the source before
relying on its export list.

Tests live in `__test__/`, never in `src/`; see `__test__/CLAUDE.md`.

## Rules

- Effect v4 only, at the version in `catalog:effected`. Consult
  `.repos/effect/packages/effect/src/cli` for `effect/cli`;
  `node_modules` wins on disagreement.
- **Process boundary (K-9, K-49), enforced by `__test__/boundaries.test.ts`.**
  `process` is read ONLY in `bin.ts`, `main.ts`, every file under
  `commands/`, and `version.ts` (`version.ts`'s
  `process.env.__PACKAGE_VERSION__` is a build-time constant the bundler
  replaces, not a runtime environment read; `@effected/workspaces/testing`'s
  `SourceBoundary` exempts it unconditionally, so it needs no explicit
  allowlist entry). `internal/tty.ts`, this package's former sole reader of
  `isTTY`/`NO_COLOR`, is deleted, as is `internal/exit.ts` (exit codes go
  through `CliExit.set`): colour is now `@effected/cli-kit`'s `CliTheme`
  decision, read through the ambient `ConfigProvider`, never a `process`
  read this package performs itself -- see [okfit's front ends build on
  @effected/{engine,cli,mcp} rather than hand-rolled
  equivalents](tooling:decisions/effected-kit-adoption).
  Every file under `render/` is pure or Effect-typed with no `process`
  access and no `@effect/platform-node` import. This package imports
  nothing from `@effected/app` at all -- enforced as a blanket
  `{ forbidImports: ["@effected/app"] }` `SourceBoundary` rule, broader
  than a three-name (`App`/`AppStore`/`AppCache`) allowlist -- config
  discovery, and the `AppConfig.layer` call that needs `@effected/app`,
  both live in `@okfit/engine`'s `config/layer.ts` now.
- **Dependency closure (K-35).** `package.json`'s `dependencies` block is the
  FULL runtime closure this package's own code, plus core's and profiles'
  peers, need: `@okfit/core`'s peers (`effect`, `@effected/config-file`,
  `@effected/glob`, `@effected/jsonc`, `@effected/markdown`, `@effected/markdown-lint`,
  `@effected/toml`, `@effected/walker`, `@effected/yaml`), `@okfit/profiles`'s
  peers (`@effected/markdown`, `@okfit/core`), and the
  CLI's own wiring (`@effect/platform-node` for `NodeRuntime`,
  `@effected/cli-kit`). `@okfit/engine` itself declares no `peerDependencies` —
  there is nothing of engine's to satisfy here. Several
  of these are never imported directly by a file under `src/` — they satisfy
  a peer of a dependency this package DOES import directly. Do not "clean up"
  an apparently-unused entry: removing one breaks whichever dependency
  declared it as a peer, at install time, not at a lint pass that can catch
  it. `@okfit/cli`'s one peer is the optional `@betterleaks/sdk`, which stays outside the bundle — the package is where
  core's and profiles' Convention A dependency chain terminates, since a CLI
  bin is installed, never depended on.
- `--format` is `CliFormat.flag(["json"], { aliases: { human: "auto" }, default: "human" })` declared once as the `Format` `GlobalFlag.Setting` (`internal/format.ts`) and attached with `Command.withGlobalFlags([Format])` to the nine commands that take it; handlers get the value through `withFormat` as `input.format`, and `main.ts`'s `renderUsageError` asks `setting(Format)` for the #485 envelope. `init` and the bare `query` group declare nothing, so `--format` there is an ordinary usage error. `graph` keeps a local flag (`custom: ["mermaid", "dot"]`, default `mermaid`) because effect 4.1.6 rejects two global settings with one flag name (spencerbeggs/effected#1435); `main.ts` checks its argv narrowly. JSON prints through `CliFormat.printJson(value, { indent: 0 })`, the same single-line bytes as before. Pass the explicit type arguments: `default` also feeds inference of the built-in set, which otherwise widens to include `human`.
- **Paths are the kit's `CliPath`** (pure strings, no `Path` service). `render/human.ts#displayRoot` (`CliPath.shown` with `strict: true`, no `oneLine` wrap) is text for a
  person and strips control, bidi, invisible and private-use characters and turns look-alike spaces into spaces; a field a program reads back (a JSON `path` or `root`) uses `dataRoot`
  (`CliPath.relative` with `climb: 0`, else the path as given) so the bytes do not change. A file link is
  `{ file, base }`, which the kit confines: a file that leaves its base gets no link. Use `CliPath.resolve` for an
  unconfined one (no okfit link needs it).
- Tests live in `__test__/`, never in `src/`.
- Relative imports use `.js` extensions; built-ins use `node:`. Type imports
  are separate `import type` statements. TSDoc on every `src/`
  export: `@public` for what `index.ts` and `main.ts` export, `@internal` for the rest. Tab indentation.
- `effected.toml` bundles every runtime dependency into the package and drops `dependencies` from the published manifest
  (`tooling:decisions/programs-are-bundled`). Its `bundle` list repeats `dependencies`: add a new one to both.
  `dist/prod/issues.json`'s `warnings` array stays empty.
- Commits are conventional, DCO signed, and never on `main`.
- Telemetry: `tooling:interfaces/telemetry` is the contract for OTLP export at the three entry points.
