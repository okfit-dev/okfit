# @okfit/lsp

The `okfit-lsp` bin: an LSP server over stdio that publishes engine
diagnostics for every present bundle of the project's bundle set in any LSP
client, Claude Code included; a document is answered by the bundle its path is
in (`okf/decisions/lsp-one-bundle-per-document.md`). The server writes nothing,
ever, to a bundle.

## Layout

```text
src/
  bin.ts         -- the shebang entry point: imports and awaits main()
  main.ts        -- ProcessGuard.run crash guards, the engine's configServicesLayer + GitHistory.layer, the profile-code gate
                     (`profileCodeTrust`: the owner, the grants, `OKFIT_TRUSTED_ROOTS`; `serve` adds `HostRestriction`),
                     LspStdio.launch/teardown under runMain; the process boundary -- owns process.stdin/stdout
                     and the exit code
  version.ts     -- LSP_VERSION, read from process.env.__PACKAGE_VERSION__, a
                     build-time constant the bundler injects -- never a
                     package.json import
  errors.ts      -- LspError: the one failure a request handler may return
  index.ts       -- public barrel: the transport seam and serve for an
                     embedder, and the names and shapes of the okfit
                     requests, notifications and commands for a client
                     (__test__/index.test.ts pins it). The registry, the
                     register* features, the publishers and the convert
                     helpers are @internal; tests import them from their
                     src/ paths
  internal/
    paths.ts       -- isUnder(root, path): whether path is root itself or
                      under it; holdingRoot and respellUnder: the spelling of a
                      bundle's root that holds a path; isConfigFileName(path): whether
                      a path is named like a config file okfit reads
                      (`okfit.toml`, `.okfit.toml` and their `.local`
                      overlays). Shared by the registry (session/),
                      session/documents.ts and features/diagnostics.ts,
                      @internal, not in the barrel
  server.ts      -- serve(transport, options): wires initialize (folders,
                     capabilities, serverInfo), initialized (one log line),
                     workspace folder and watched-file notifications,
                     document sync and diagnostics onto the transport, then
                     listens; ServeOptions { delay, maxWait, distribution },
                     ServeServices. Wraps the transport once with
                     withMessageSpans, and opens each queued notification's
                     span around its unit (enqueueNotification);
                     UNSPANNED_NOTIFICATION (didChange) is the one exclusion
  convert/
    platform.ts    -- URI_OPTIONS: the `LspUri` path syntax (win32 or posix)
                      from `node:os`, passed to every `LspUri.toPath` /
                      `fromPath` call (file: URI <-> absolute path comes from
                      `@effected/lsp`'s `LspUri`; None for a non-file or
                      malformed URI); @internal, not in the barrel
    diagnostic.ts  -- SEVERITY, toLspDiagnostic: RenderedDiagnostic (engine) ->
                      LSP Diagnostic (data: source, plus fix on a fixable
                      migrate finding); sourceIndexOf: a bundle concept's own
                      line index (the loaded document's, built once by its
                      parse), which the publisher converts every diagnostic
                      of a file through
    range.ts       -- toLspRange, toLspLocation: DiagnosticRange (core) -> LSP
                      Range/Location, end position re-mapped through the file
                      text or its line index (`string | SourceIndex`) the
                      same way toLspDiagnostic's does; asSourceIndex: the
                      @internal string-or-index to index step they and
                      features/locate.ts's offsetOf share
    bom.ts         -- hasBom, toBufferPosition/fromBufferPosition/toBufferRange/
                      toBufferLocation, bomAt: loaded-bundle ranges (BOM-less)
                      to the editor's coordinates (line 0 one character
                      right for a buffer that starts with a BOM) and incoming
                      positions back; @internal, not in the barrel
    markdown.ts    -- escapeMarkdown, plain-text rendering of text from a bundle that is not the
                      project's own (hover, symbols); @internal
  protocol/
    LspTransport.ts -- the seam: LspTransportShape, ListenOutcome, the
                       LspTransport service tag
    reference.ts    -- makeReferenceTransport: the seam over
                       vscode-languageserver
    messageSpans.ts -- withMessageSpans(transport) (@internal, not in the
                       barrel): wraps initialize, shutdown, initialized and
                       every onRequest handler in the kit's `LspTrace` span
                       naming its method; onNotification is passed through
                       (serve spans the queued unit instead)
    types.ts        -- type-only re-exports of the protocol types
                       (InitializeParams, LspDiagnostic, Did*Params,
                       DocumentLink*, DefinitionParams, ReferenceParams,
                       Location, Range, Position, Hover*, MarkupContent,
                       WorkspaceSymbol*, SymbolInformation, ...) plus the
                       numeric constant SYMBOL_KIND_OBJECT (19, SymbolKind.Object)
  session/
    documents.ts    -- OpenDocument, OpenDocuments (the read-only
                       get(path) view code actions and commands compute
                       edits against); DocumentMemoryShape,
                       makeDocumentMemory (@internal, not in the barrel): a
                       registry-wide Ref<Map<absolutePath, {text, version}>>
                       of open documents, keyed by absolute path (ownership
                       shifts with the workspace folder set, so this is not
                       per-folder). The engine holds the buffers themselves
                       (the window engine's `RootSession.open/change/close`);
                       this memory is what the publisher and the features
                       read an open document's text and BOM state from
    scheduler.ts    -- makeScheduler: the debounced revalidate trigger.
                       Scheduler { schedule, settle }; schedule coalesces a
                       burst behind a fixed delay and never downgrades a
                       tier to "edit" once "full" is requested; a schedule
                       during a run queues exactly one more run; a burst
                       that never goes quiet for delay still runs at most
                       maxWait after the first schedule of an idle
                       scheduler (SchedulerOptions.maxWait). State lives in
                       one SynchronizedRef with a single writer at a time
                       (the chain is forked with the scheduling fiber's
                       `Tracer.ParentSpan` omitted, so a revalidate is a
                       root span, never a child of the message that
                       scheduled it):
                       schedule's idle-or-pending transition and every
                       chain-side write (phase to running, the post-run
                       rerun-and-reset, the finalizer's reset-to-idle) all
                       go through the ref's own guarded modify/update, each
                       chain-side write gated on a fiber-identity check
                       against the entry it reads. schedule never awaits
                       Fiber.interrupt on the chain it replaces -- that
                       would wait on the superseded chain's finalizer,
                       which needs the very permit schedule is holding --
                       it forks the interrupt into the scheduler's scope
                       instead and returns
    window.ts       -- makeWindowEngine, WindowEngine, RootSession, RootOutcome:
                       the window's engine, one `Engine` over every workspace
                       folder, built with `disabledChecks` of `untracked`,
                       `config-local-tracked` and `private-concept-named` (the three that ask git: a keystroke
                       and a save leave them to `okfit validate`) (`resolve`, `resolveAll`, `remove`, `configChanged`, `present`, `folder`,
                       `revalidate(root, tier, now)`, `session(root, config)`,
                       `rejections()`). Folder operations (`resolve`, `resolveAll`, `remove`,
                       `configChanged`) run one at a time under a semaphore
                       and apply uninterruptibly; the wait for the turn and the
                       wait for files are interruptible, and the files of all the
                       folders of one operation get `CONFIG_READ_LIMIT` (ten
                       seconds) together, after which a folder that was not read
                       is `stalled` and nothing of it was applied: resolve several
                       folders with one `resolveAll`, never in a loop. `remove(folder, unless)` asks
                       `unless` in the turn it removes in. A config
                       edit that does not load keeps the last good value in
                       force and is a rejection (`rejections()`); so is a project or
                       local file that never was good, while every folder that
                       holds it is resolved. `RootSession` is what a
                       handle holds (buffers, the last bundle/graph/signals,
                       `config()`, `planMigration`, `fixesIn`, `revalidate`)
    serving.ts      -- servingOf: what a root is for every folder that serves it.
                       One folder decides, and its entry is taken whole: the
                       first in workspace order that holds the profile's code
                       (`entry.held`), else the first whose own bundle it is,
                       else the first (the engine's `decidingView`). `access` is the narrowest of all, `own` is all of
                       them, `limit` is the entry a refusal's reason is
                       from, and the folder it is of when that one's config stopped loading. `declaredOf` (registryState.ts)
                       is what every folder's last loaded set declares of the root, an invalid mount and one whose own config cannot be read (`ceiling: "unread"`) included: it
                       narrows `access` and `own`, and does nothing else. A read-only bundle around the root limits it too; one inside it does not. `fileLimitOf` is the same for one file, by the roots that hold it. Shared by the handles and the `okfit/bundles` rows.
                       Only a change of what the deciding folder sees, or of the
                       access, installs a handle that is announced
                       (`__test__/features/sharedRoot.test.ts`)
    places.ts       -- placeOf, filePlaceOf (@internal): where a root or a file is, by device and inode of it and of each
                       directory above it, never by folding case. `folders.ts` asks for every root before it records an answer
                       (`State.places`), and `declaredOf` and `fileLimitOf` compare roots by it
    repository.ts   -- makeRepositoryDocuments: the open documents outside every bundle that `[markdown] files` names
                       (`okf/decisions/repository-scope.md`): which are in the scope (git asked on open, save, a watched change and a
                       folder resolution, never on a keystroke), their findings over the buffer, and what the code actions read
    registryTypes.ts -- what the registry answers (SessionRegistryShape), takes (SessionRegistryOptions) and hands out
                       (SessionHandle, SetResolution, SessionLookup). `makeWindow` is the seam the tests share with
                       production: it builds the window, `makeWindowEngine` by default, and `__test__/utils/setWindow.ts`
                       wraps that one to answer sets of its own
    registryState.ts -- the registry's one State and the pure reads of it (which folder decides, what a folder sees of a root,
                       whether that changed)
    setResolution.ts -- the pure reads of one SetResolution: its config files, its bundles' outline, its mount directories
    folders.ts      -- makeFolders: what each folder resolves to, through the window. Numbers and records the answers, reports them
                       (`onResolve`, `onSetChanged`, `onStalled`, the log), counts the events (`newEvent`, `outdated`) and the late
                       reads (`allowRetries`, `mayRetry`), and holds `mountPaths` and `moved`. Knows nothing of the roots
    roots.ts        -- makeRoots: one handle per served root. `reconcile(folders)` moves each root once for all the folders of an
                       event, so folders that share a root install and announce one handle; `follow` is that, then the bundles
                       of a folder that recovered. `ensure` installs a root for every folder that sees it, not only the
                       one that asked
    configEvents.ts -- makeConfigChanged: `configChanged(paths)`, over the two above
    registry.ts     -- makeSessionRegistry: puts those together, and holds the operations over both the folders and the roots
                       (`sessionFor`, `warm`, `refresh*`, the folder set). Together they are bookkeeping over one window engine.
                       A folder's bundle set is `window.resolve(folder)`; the
                       registry builds and disposes no session, only a
                       `SessionHandle` per served bundle root (its entry, the
                       window's `RootSession` for the root, a scheduler). State
                       is one Ref of { folders, nextPlace, settled, roots: bundleRoot -> entry };
                       `settled` is each folder's newest answer with the number
                       of its event, and an older answer never replaces it. A
                       root entry holds the handle, its scope, the entry
                       each folder resolving to it saw (the refcount) and what
                       those come to (serving.ts, below). sessionFor
                       resolves the owning folder's set fresh (bundleForPath)
                       and gets or installs the handle; sessionAt answers the
                       live handle whose root (or real root) holds a path and
                       never resolves. A fresh resolution whose entry for a
                       live root changed (fingerprint, config, profile)
                       installs a fresh handle object around the same
                       scheduler and scope, calls `onEntryChanged` and
                       schedules a `full` revalidate: `onDispose` is not run
                       and nothing is cleared, the next revalidate's `changed`
                       map carries the difference. `onDispose` runs only when a
                       root stops being served (its last folder removed, the
                       set dropped it, or the folder failed to resolve). A
                       config event (`configChanged(paths)`, from the
                       diagnostics feature's watched-files handler) passes every
                       changed path named like a config file, and every config
                       path the window has on record, to `window.configChanged`
                       (the engine finds out which are gone), then brings
                       each resolved folder in line like a fresh resolution and
                       reports each live root whose folder holds an accepted
                       config to `onConfigAccepted`. `refreshRoot(handle)`
                       re-resolves the deciding folder of a root (a full revalidate
                       starts with it) unless it was resolved since the last event, and the others that serve it when that one
                       is stalled. `refreshStalled` resolves the stalled folders
                       again, at most three times in a row each, and announces
                       the roots of those it can read; the server queues it
                       (`feature.onReadAgain`) on `onLateReadEnd`. A user or
                       file event calls `allowRetries(path?)` first (a command that validates again
                       calls `newEvent`, which `allowRetries` and every folder change do too: what
                       was resolved before it no longer serves a full revalidate), which
                       starts the count again; a request never does. After every resolution `onResolve`
                       gets the folder's set and the window's `rejections()`
                       (the set report is published from them), and so does
                       every other folder that shows a rejection that moved;
                       `onStalled` is told once of a folder whose files did not
                       answer,
                       `onFolderDropped` clears it. `referenceContext(handle)`
                       asks the engine what a handle's named references resolve
                       against (`Engine.referenceContext`). Every
                       transition is one synchronous Ref.modify: resolution,
                       `Scope.close` and `onDispose` run outside it, and a
                       replacement is swapped in before the old entry is
                       disposed. A resolution that ends for a folder the
                       registry no longer holds records nothing, installs
                       nothing and takes the folder out of the window again.
                       A folder removed and added again meanwhile is resolved
                       again. Closing the server interrupts a resolution that
                       waits for its files; one that is applying finishes
  features/
    profileWatchers.ts -- makeProfileWatchers(transport, registry, supported, extraFiles?): { sync }; the user's grants file
                       (`profileGrantsPath`) and the user and system config files (`machineConfigPaths`) are watched with the profile files
                       (`session/userFiles.ts` tells their events, by name or by real path), and an event for one re-resolves every folder and
                       revalidates every live bundle (`feature.onUserFilesChanged`); the `profile-code-skipped` and `markdown-rules-skipped` diagnostics carry
                       `data.held { reason, remedy }`; one dynamic
                       `workspace/didChangeWatchedFiles` registration (id `okfit-profile-files`) of relative patterns over the real
                       manifest and module paths the engine loaded (`registry.profileFiles`, a source with a `digest`), never text from
                       a manifest; only when the client declares dynamic registration and relative patterns, after `initialized`;
                       at most 256 profile files (the user's files are watched besides, never cut by the cap, and the mount directories under a cap of their own), none whose name holds a glob character; one request at a time, each answered within ten
                       seconds; a client that refuses it is not asked again. `registry.configChanged` also forwards these files'
                       events, so a profile reloads through the engine's gate. `setReport.ts` places each entry's own issues
                       (a profile that did not load), not only an invalid entry's
    documentSync.ts -- DocumentEvent, registerDocumentSync: the four
                       textDocument/did* notifications as events on
                       absolute paths; non-file URIs dropped;
                       DOCUMENT_EVENT_METHOD (@internal): the one spelling
                       of the four method names
    diagnostics.ts  -- makeRevalidatePublisher(transport, documents, links?):
                       builds a DiagnosticsPublisher { publish, clear,
                       publishSet, clearSet } -- `publish` is the
                       RevalidatePublisher a SessionRegistry's onRevalidate
                       calls back into (a full revalidate first re-resolves its
                       folder through `links.registry().refreshRoot`, on a
                       uninterruptible fiber of the publisher's own scope (the
                       server's), which it joins, so a release
                       that closes the running chain's own scope never waits on
                       that chain; then `handle.session.revalidate`, then the
                       publishDiagnostics fan-out of the outcome, see
                       Publishing rules). Each file's send-then-remember step
                       runs inside Effect.uninterruptible: the notification is
                       sent before the remembered-non-empty set is updated, and
                       an external interrupt (a dispose's Scope.close, which
                       awaits this chain fiber) cannot land between the two --
                       otherwise a revalidate that cleared a URI could be
                       interrupted after updating memory but before sending
                       `[]`, and a later `clear` would never re-send it.
                       `clear(root)` publishes [] for every URI still remembered
                       for `root` and forgets it, and is what the registry's
                       onDispose is built from. `publishSet(folder, resolution,
                       rejections)` publishes the set report, merged across
                       folders per URI (one finding once however many folders
                       report it; `[]` once no folder does).
                       makeDiagnosticsFeature(registry): builds
                       DiagnosticsFeature { onDocumentEvent, onWatchedFiles,
                       documents }, owning a session/documents.ts
                       DocumentMemoryShape (exposed read-only as
                       `documents`). The publisher is built before the
                       registry and passed in as onRevalidate, with `clear`
                       composed into onDispose; the `links` registry is a
                       forward reference `server.ts` sets once the registry
                       exists.
    setReport.ts    -- setReportFor (@internal): the findings of the bundle set itself, plus the
                       window's rejections of config files under (or named by) the folder's
                       set, grouped by the file each is published on (the config file when
                       none is named)
    refusals.ts     -- writeRefusal, fileRefusal, heldReason, readOnlyReason (@internal; the two file ones also hold a file of a read-only bundle inside or around a writable one, of any folder (`registry.fileLimit`) or by its own config, and a link to such a file (`filePlaceOf`)): the typed `LspError`
                       (code -32803, data `{ _tag, bundle?, bundles }`) a command answers for a file
                       in no bundle, in an invalid or not-mounted bundle, or in a read-only one. A command asks before it
                       starts and again in `sendEdit` (commands.ts), the one place that sends an edit
    crossBundle.ts  -- following a named reference into another bundle for hover and definition
    locate.ts       -- position and identity helpers navigation.ts,
                       hover.ts and symbols.ts share (all @internal, not in
                       the barrel):
                       conceptAtPath (delegates to the engine's conceptFor),
                       offsetOf(text, position) (LSP position -> UTF-16
                       offset, the inverse of DiagnosticRange.fromOffset's
                       line/character mapping; a character past the end of
                       its line clamps to that line's end), edgeAt(graph,
                       bundleRelativePath, offset) (the outgoing edge whose
                       recorded position contains offset, ties broken by the
                       shorter span), definitionOf(bundle, conceptId) (see
                       Navigation below)
    navigation.ts   -- registerNavigation(transport, registry, documents): textDocument/
                       documentLink, textDocument/definition,
                       textDocument/references (see Navigation below)
    hover.ts        -- registerHover(transport, registry, documents): textDocument/hover;
                       renderHover (@internal, not in the barrel) is the
                       pure markdown renderer, tested directly (see Navigation below)
    symbols.ts      -- registerWorkspaceSymbols(transport, registry, documents):
                       workspace/symbol across every live session (see
                       Navigation below)
    concepts.ts     -- registerConcepts(transport, registry) and
                       notifyBundleChanged(transport, root, reason): the
                       okfit/concepts request and okfit/bundleChanged
                       notification, okfit's own protocol extensions for an
                       editor's concept explorer (see Custom methods below)
    bundles.ts      -- registerBundles(transport, registry): the okfit/bundles
                       request, a DeclaredBundle row per declared bundle,
                       present or not (see Custom methods below)
    names.ts        -- OKFIT_COMMANDS, OKFIT_CODE_ACTION_KINDS: the command
                       ids and code action kinds server.ts advertises in
                       INITIALIZE_RESULT.capabilities, shared with the
                       features that implement them and copied into the VS
                       Code extension
    edits.ts        -- EditFailure, EditTarget, editTarget, derivedStatusOf, statusTextEdits,
                       verifiedTextEdits, toBufferEdits (@internal), resolveActor, versionedEdit,
                       describeFailure: the edit machinery actions.ts and
                       commands.ts share -- one request's target (current
                       buffer text and version), TextEdits for a concept's
                       status or verified entry, human-actor resolution and
                       the versioned WorkspaceEdit; also conceptSnapshot
                       (@internal, not in the barrel), the registry ->
                       {concept, config, projectRoot} lookup inlayHints.ts
                       draws on (see Code actions below)
    actions.ts      -- registerCodeActions(transport, registry, documents, options?):
                       textDocument/codeAction; CodeActionOptions
                       { disabledSupport? } (see Code actions below)
    fixActions.ts   -- fixActions (@internal): the quickfix of each diagnostic whose
                       finding carries a fix, and source.fixAll.okfit (see Code
                       actions below)
    commands.ts     -- registerCommands(transport, registry, documents): workspace/
                       executeCommand, RevalidateResult (see Commands below)
    inlayHints.ts   -- registerInlayHints(transport, registry, documents):
                       textDocument/inlayHint; the pure hintsFor(concept, now)
                       (tested without a harness) (see Inlay hints
                       below)
```

The Layout tree above is a map, not a substitute for reading source: it
names files and their headline exports, not every symbol. Later tasks
extend this tree; read the file before assuming its export list from this
tree alone.

Tests live in `__test__/`, never in `src/`; see `__test__/CLAUDE.md`.

## Publishing rules

- Tier per event: `didOpen` and `didSave` schedule the `full` tier;
  `didChange` and `didClose` the `edit` tier. A watched-file change
  schedules `full` on every live session, after the config event: every
  changed path named like a config file (and every config path the window has
  on record) goes to `registry.configChanged` as one event. A config that
  fails to load never disposes or clears anything: the last good config keeps
  serving every document, and the rejection is a diagnostic on the config file
  (below). A config that loads and changes a bundle's entry installs a fresh
  handle for that root (`onEntryChanged`) and schedules its full revalidate,
  once however many workspace folders share it; the diagnostics that differ
  under the new config reach the client through the next revalidate's diff. A
  full revalidate resolves its folder first (the same resolution a fresh open
  does) unless the folder was resolved since the last event, so one event resolves
  each folder once (`__test__/features/sharedResolution.test.ts`); an edit revalidate only validates.
- **Dropped session.** Whenever a bundle root stops being served --
  `removeFolders`/`setFolders` dropping the last workspace folder that resolves
  to it (dropping one of several folders sharing a root disposes nothing), the
  folder's set no longer containing it, or its folder failing to resolve -- the
  registry's `onDispose` runs once for that root, and `clear(root)` publishes
  `[]` for every URI that root had last published non-empty, then forgets it. A
  URI a normal publish already emptied (and so already dropped from the
  remembered set) does not get a second `[]` from a later dispose. A config
  change is never a drop.
- A folder whose set failed to resolve is resolved again on `didOpen`,
  `didSave`, a command and any watched-file change under it (`registry.failed`
  lists them); a folder that now resolves serves every present bundle again. The
  failure is logged again only when its message differs from the last one
  logged for the folder.
- One `textDocument/publishDiagnostics` per URI with a key in the engine's
  `changed` map, and nothing else: a URI whose set did not change is not
  republished, one whose set became empty publishes `[]`, and a file
  that is not open publishes like one that is (a cross-file break). The
  list sent is the URI's whole current set, read from the `Validated`
  outcome's `current`.
- A bundle-level diagnostic (engine file `""`, for example
  software-project's `software-project/project-missing`) publishes against the bundle
  root's `index.md`, together with that file's own diagnostics in one
  notification: either key changing resends both, and a revalidate that
  changes both sends the URI once. Dropping the session clears that URI once.
- The OKF 0.3 migration report is part of the diagnostics. Every revalidate
  carries the migration target (`OKF_SPEC_VERSION`), and the engine decides on
  each one: a bundle that reads as older than 0.3 carries `migrate`
  diagnostics (at least one version finding: `okf-version-older`, or
  `okf-version-undeclared` when none is declared), a current one carries none.
  There is no toggle and no source action. An edit to the open
  `index.md`'s `okf_version` clears or restores the report from every file on
  the next revalidate. A fixable finding's diagnostic carries `data: { source:
  "migrate", fix }` with the fix kind, for a client to act on; a finding with
  nothing to fix (an undeclared bundle with no root index, say) carries no `fix`.
- **The bundle set.** The registry resolves the set per workspace folder
  (`window.resolve`) and keeps one handle per present bundle, keyed by bundle
  root. The set is resolved on open, save, watched changes, full revalidates
  and commands; an **edit revalidate** never resolves. Each bundle is validated
  by its own config with its named-reference lints, against the other bundles
  of the set as the window last loaded them.
- **The set report.** The findings of the set itself (an unparseable bundle
  config, a tracked local config) publish on the file they name, else on the
  consumer's config; per folder, merged per URI across folders, resent only
  when changed, cleared with the folder. An unresolvable set is one
  `config-invalid` error on the config file the engine's failure names (`site.path`),
  on its range when it has one, or on the project's config (`site.projectConfig`) when
  the set could not be built: that failure's own path can be a directory or outside
  the folder, so only the message has it. The message leads a failed read with its
  phase (`describeFolderError`). A **rejected config** (a config file that changed to text
  that does not load, while an earlier text of it is still in force) is the
  engine's finding, published on its own file when it is under the folder, else on
  the consumer's config, with the engine's range, as one capped plain line. A
  folder that cannot use the new text keeps its last good set; the file carries
  one diagnostic, and fixing it clears it once. A project or local file that
  was never good (a new local file that does not parse) is shown the same way
  while its folder is resolved. A folder with no earlier good config is `Failed`
  and the `config-invalid` is the set report's, with no document diagnostic. A mounted bundle's own config
  rejected while the consumer's loads is published as `bundle-config-invalid`
  on that file, at the most severe level the folders that mount it configure (`off` shows nothing), and the bundle keeps validating by its last good config.
- **A refused checkout.** A bundle in a declared checkout whose own git config
  the engine refuses (`Refused` outcome) first has everything it had published
  cleared (the engine holds no result for it), then publishes one
  `bundle-config-invalid` error (engine `refusedCheckoutFinding`, always an
  error, one plain line) on that bundle's root `index.md` and keeps the
  session. The next successful revalidate reports every file again, which
  resends that file and so clears the finding. Without a checkout the failure
  stays a logged warning.
- Text from a bundle that is not the project's own is `untrustedLine` before it
  is published.
- A revalidate that fails otherwise (`Failed`) logs one warning naming the
  bundle root and publishes nothing; a root the window holds no inputs for
  (`Unknown`) publishes nothing.
- A document outside every bundle root that the project's `[markdown] files` names publishes its
  `markdown/*` and `hard-wrapped-paragraph` findings while it is open, and `[]` once closed. A listing that fails logs a warning and publishes nothing.
- A non-`file:` URI (`untitled:`, ...) is ignored. So is any other document outside
  every bundle root (a `README.md` the config does not name, or any file while no
  folder is open); a folder added later serves the next event for it.
- Notification work runs on one queue drained by a single fiber, in the
  order the client sent it; the transport itself runs every handler on its
  own fiber, so without the queue a `didChange` could overtake the
  `didOpen` before it. `shutdown` drains that queue up to its own arrival,
  then waits for every scheduler to settle, so work sent before it is
  published before the response. It waits `CONFIG_READ_LIMIT` at most.

## Navigation

`registerNavigation` (`src/features/navigation.ts`) wires
`textDocument/documentLink`, `textDocument/definition` and
`textDocument/references` onto the transport. Every handler runs on the
transport's own request fiber, never the notification queue: a request is
answered synchronously from whatever the owning session's last revalidate
produced, and never schedules or waits on one (decision 4 of the phase 4
plan). `registry.sessionAt(path)` then `session.bundle()`/`session.graph()`
gives that snapshot; a missing session, a bundle or graph that has never
loaded (before the first revalidate), a non-`file:` URI, or a path outside
every bundle root all answer `null`/`[]` -- never a hang.

- **`textDocument/documentLink`** answers every locatable edge out of the
  concept at the requested file: a `concept` or `file` target's `target` is
  the resolved absolute path's `file:` URI and `range` is the edge's own
  recorded position; a `missing` target is omitted entirely (there is
  nothing to link to). A raw body link whose URL is an actual URL (RFC 3986
  scheme or `://`) is never a graph edge at all -- `Graph.fromBundle` drops
  URL, self, external and descriptor links before building edges -- so
  `documentLinksOf` also walks `document.links` directly for those and
  reports the URL string itself as `target`.
- **`textDocument/definition`** finds the edge at the request position with
  `edgeAt` (`features/locate.ts`), then locates its target (decision 5): a
  `concept` target's definition is its first depth-1 heading's range, else
  its frontmatter block, else `0:0` (`definitionOf`); a `file` target's
  definition is that file's own `0:0`; a `missing` target, or no edge at the
  position at all, answers `null`.
- **`textDocument/references`** answers with one `Location` per predecessor
  edge into the concept the requested file itself is (not the position under
  the cursor) -- every edge in the graph whose `to` is that concept's id,
  each at its own recorded range in the referring file, **excluding a
  self-loop** (`edge.from === edge.to`): a concept whose own `resource` field
  happens to reference its own file is, by the graph's own construction, one
  of its own predecessor edges, but pointing a concept at itself is never a
  reference from somewhere else, so it is filtered rather than reported.
  `context.includeDeclaration` adds the concept's own definition location
  (`definitionOf`) to the result.
- **`textDocument/hover`** (`features/hover.ts`) answers one of three kinds
  (decision 6), each rendered by the pure `renderHover`: an edge at the
  position (`edgeAt`, body link or frontmatter path field) renders the
  target concept's title, type, status, trust tier (`Derive.trustTier`) and
  staleness (`Derive.staleness`, against a `now` read once per request with
  `DateTime.now`) and an integrity line (current, none, or drifted with the
  reason) from `Trust.signals`; the `type:` value (located with
  `DiagnosticRange.forFrontmatterPath(document, ["type"])`) renders that
  type's `description`/`guidance` from `session.config().types` (a string a profile wrote, `session.profileProse()`, renders as another author's text even in the own bundle); a top-level
  frontmatter key on its own line (`^key:`, no leading whitespace, inside the
  frontmatter block) renders that field's `description` from
  `session.config().types[type].fields[key]` -- located with a one-line
  regex bounded by the frontmatter block's own range, not a second
  `frontmatterPathRange`-style lookup, since that helper locates a value's
  span and the key itself has none. Anything else, or any of the above with
  nothing declared for it, answers `null`. `Hover.contents` is a
  `MarkupContent` with `kind: "markdown"`.
- **`workspace/symbol`** (`features/symbols.ts`) answers with one
  `SymbolInformation` per matching concept across **every live session**
  (`registry.sessions`, not just the requested file's session): `name` is
  the title (the id when there is no title), `containerName` is the type,
  `kind` is `SYMBOL_KIND_OBJECT`, `location` is `definitionOf`. The filter is
  a case-insensitive substring over id and title; an empty query matches
  every concept. Results are deduplicated by definition URI, not id (two
  bundles each with a `project` concept are two symbols), sorted by id then
  URI, and capped at 200.

Bundle-relative and absolute paths round-trip through `LspUri` (`@effected/lsp`, with `convert/platform.ts`'s `URI_OPTIONS`) only;
range conversion goes through `convert/range.ts`'s `toLspRange`/
`toLspLocation`, which re-map a `DiagnosticRange`'s end position through the
file's line index the same way `convert/diagnostic.ts`'s `toLspDiagnostic`
does. Each takes `string | SourceIndex`: pass the loaded document's own
`lineIndex` (built once by its parse) wherever a document is held, so a file's
ranges share one scan; a string is scanned on every call.
Those ranges are computed over the loaded source, which never has a BOM (the
engine's overlay reads an open document as its file on disk would), but the
editor's buffer keeps it as one character on line 0. So every range sent
(diagnostics, inlay hints, document links, definition, references, workspace
symbols) goes through `convert/bom.ts` for the URI it names, and every
incoming position (hover, definition) maps back, from the open-document
memory (`documents`, a required parameter of each `register*` feature that
maps ranges, shared with the diagnostics publisher). The publisher also
remembers each URI's BOM state and resends it when that changes, even with
the engine's set unchanged. VS Code strips the BOM before sending a
document; a client that sends the file's raw text does not.

## Custom methods

`registerConcepts` (`src/features/concepts.ts`) wires `okfit/concepts` onto
the transport for the VS Code extension's concept explorer (LSP roadmap
phase 6); `notifyBundleChanged` (same file) sends `okfit/bundleChanged`. Both
are okfit protocol extensions, named with the `okfit/` prefix since the LSP
specification reserves `$/` for its own and leaves vendor prefixes to
implementations. `INITIALIZE_RESULT.capabilities.experimental` advertises
`{ okfitConcepts: true, okfitBundles: true }` so a client can feature-detect.

- **`okfit/concepts`** (over the whole set: every present bundle is warmed up and
  answered) first warms up: every current workspace folder
  (`registry.folders`) gets its session built via `registry.sessionFor` if it
  has never been resolved, and every live session (`registry.sessions`) whose
  `bundle()` is still `None` **and** whose `bundleRoot` has never been warmed
  this session runs a first `full` revalidate through the normal scheduler
  path (`handle.scheduler.schedule("full")` then `.settle`), so a client that
  asks before any document is open still gets a populated result. Warm-up
  runs **at most once per bundle root per session**: the root is recorded in
  `registerConcepts`'s own warmed-roots set before the schedule runs, so a
  root whose bundle still fails to load after that attempt is never
  re-scheduled by a later request -- a multi-root window with several stale
  workspace `@okfit/lsp` builds no longer schedules one revalidate per
  request per broken root. Only a change gives a root another attempt:
  `server.ts` wires `registerConcepts`'s `forgetWarmup` into the registry's
  `onDispose` (the last workspace folder resolving to a root going away, or the
  set dropping it), `onEntryChanged` (a fresh resolution changed the root's
  entry) and `onConfigAccepted` (a config file of the root's folder was
  accepted) callbacks, through a forward-reference box, since `registry` must
  exist before `registerConcepts` can be built -- so a fixed config, or a
  folder re-added after removal, is retried on its next `okfit/concepts`
  warm-up rather than staying permanently skipped. Nothing warms up on its own -- a server nobody sends
  this request to (Claude Code, still lazy-by-default) builds no session it
  otherwise wouldn't have. It then answers from every live session's
  last-loaded bundle: one `BundleSummary` per session whose `bundle()` is
  `Some` (a session whose bundle still never loaded -- no config, or one that
  failed -- contributes no entry), each carrying `root`, `rootUri`,
  the handle's `name` (through `untrustedLine`), `own` and `access`, the resolved `profile` name (`session.config().bundle?.profile`, with the
  documented `"none"` sentinel -- profile merging disabled -- mapped to
  `undefined`; `OkfitConfig.DEFAULTS.bundle.profile` is always
  `"software-project"`, so an unset `profile` key never itself yields
  `undefined`), and one `ConceptSummary` per concept with a definition
  location (`definitionOf`, `features/locate.ts` -- same exclusion as
  `workspace/symbol`). A concept's `status` is `Derive.status` (absent, null, `""` and `[]`
  are `stable`; a value outside the vocabulary is `unknown`, with its text in `rawStatus`); `stale`
  is `Derive.isStale` against `now` read once per request; `tier` and
  `integrity` come from the session's trust signals. Concepts are
  sorted by type, then title, then id; bundles by root.
- **`okfit/bundles`** (`registerBundles`, `features/bundles.ts`) resolves every
  folder's set (`registry.refreshFolder`, nothing warmed up) and answers the
  engine's `bundleRows` over it, a not-mounted or invalid bundle included: a row,
  never an error. Rows are in declaration order, one per root across folders with
  the narrowest access (`registry.declared` adds what a folder that stopped loading, or an invalid mount, declares). The count comes from the bundle a session holds, else from
  disk. Texts are cleaned here (`untrustedLine`, the path `verbatim`), and
  `readOnlyReason` and `mount` (a missing checkout okfit manages) are added. A
  folder whose set does not resolve has no rows.
- **`okfit/bundleChanged`** is sent from the registry's own `onRevalidate` and
  `onDispose` callbacks (`server.ts`), after `publisher.publish`/`.clear`
  respectively -- never from `features/diagnostics.ts` itself -- so a client
  that re-fetches `okfit/concepts` on this notification always sees the
  diagnostics the matching publish already sent. `reason` is `"revalidated"`
  for a completed revalidate (regardless of whether anything was actually
  republished) and `"dropped"` for a root that stopped being served (the last
  workspace folder resolving to it going away, the set dropping it, or its
  folder failing to resolve). A config change shows as `revalidated`, never
  `dropped`. `"set"` comes from the registry's `onSetChanged`, with the
  **workspace folder** as `rootUri`: a resolution's bundles (name, root and, for a
  mounted one, state) differ from the folder's last. Compared and stored in one
  `Ref.modify`, so once per change; never for a first resolution. The watched-files
  handler re-resolves the folders `registry.moved(paths)` names (a checkout or
  bundle that came or went, or an in-flight record in `set.unsettled.records` that changed), and
  `registry.mountPaths` are those records and the directories the client is asked to watch, there or not, with those above them inside the project
  (`__test__/features/setChanged.test.ts`): at most `MAX_WATCHED_MOUNTS`, what a
  project's config names first, then the checkouts' own in turns.

## Code actions

`registerCodeActions` (`src/features/actions.ts`) wires `textDocument/
codeAction` onto the transport. A missing session, an unloaded bundle, a
non-`file:` URI, a path outside every bundle root, or a buffer whose
frontmatter no longer parses all answer `[]`, never a hang, same posture as
hover and navigation. Every edit it offers is computed by
`src/features/edits.ts`, the module `src/features/commands.ts` (Commands
below) also shares:

- `editTarget(registry, documents, path)` resolves one request's
  `EditTarget`, once per request: the concept must exist in its session's
  last-loaded snapshot, but every edit is computed against its **current**
  text -- `documents.get(path)`'s open buffer (the diagnostics feature's
  document memory, `DiagnosticsFeature.documents`) when there is one, else
  the file as the last revalidate loaded it. The snapshot lags a keystroke
  by the scheduler's debounce plus a whole-bundle load; splicing at its
  offsets corrupted a buffer that had moved on (final review I1). The raw
  `status` and every `verified[].by` are read from that same text
  (`FrontmatterSource.split` + `YamlDocument.parse(...).toValue()`), as is
  `generated` (core's `Generated` decode; absent, malformed or without `at` is `undefined`) and
  the frontmatter block's LSP range. `version` is the buffer's version, or
  `null` for a document that is not open.
- `versionedEdit(uri, target, edits)` wraps the edits as `documentChanges:
  [{ textDocument: { uri, version }, edits }]`, never unversioned `changes`,
  so a client whose buffer changed after the request refuses the edit
  instead of applying it at stale offsets.
- `statusTextEdits(target, status)` and `verifiedTextEdits(target, actor,
  now)` wrap `@okfit/engine`'s `FrontmatterEdits.status`/`.verified`: each
  `MarkdownEdit`'s whole-file offset into `target.text` becomes an LSP range
  through one `LineIndex` built over that text for the whole batch
  (`toTextEdits`: `DiagnosticRange.fromIndex` then `toLspRange` over it).
  `FrontmatterEdits` keeps a BOM in its offsets, so these are the editor's
  offsets already and need no shift; `editTarget` splits the buffer after its
  BOM (`EditTarget.bom`, core's fence detection reads a leading BOM as no
  fence) and `contentDigestOf` hashes the text the loader reads, without it.
  A buffer that starts with a BOM is a concept like any other, and no edit
  covers the BOM (#532; `__test__/features/actions.test.ts`'s BOM case).
  `verifiedTextEdits`
  fails `DraftCannotBeVerified` for a draft, `DeprecatedCannotBeVerified` for a
  deprecated concept, `NotCurrent` when `now` is before `generated.at` (OKF 0.3 5.3, R33: the entry would not count; the engine's
  `VerifyNotCurrentError` is the CLI's side of the same rule), and `AlreadyVerified` when
  `actor` already holds the CURRENT binding (`Trust.evaluate`, which sees `EditTarget.generated`; a drifted, superseded or
  verified-before-change entry does not count, so such a concept can be re-verified) -- `okfit verify --all`'s
  skip rules, not the single-concept `okfit verify <id>`'s.
- `toBufferEdits(source, edits, bom)` is `toTextEdits` for a text without its BOM, its
  ranges put back through `toBufferRange`: what the engine's edits and the suppress
  comments go through.
- `resolveActor(handle)` wraps `Derivation.verifier({ cwd: handle.folder,
  config })` (`handle.folder`, never `bundleRoot`: V-7's cwd) and fails
  `ActorUnresolved` on its typed failure only (no human resolves, `okfit.actor`
  is invalid, or the human is not on a non-empty `[actors].humans`); a defect (a
  git subprocess crash) or an interrupt still propagates.
- `describeFailure(failure)` renders any `EditFailure` as a short message,
  what `commands.ts` surfaces as an `LspError`'s message; a code action
  never surfaces one -- a failed edit just omits that action.

The action set, in order, after any migration quick fix:

- **Fix quick fixes** (`fixActions.ts`). For each diagnostic in
  `params.context.diagnostics` whose finding carries a `Diagnostic.fix`: that fix, kind
  `quickfix`, under its own title, `isPreferred` when it is safe and not when it is a
  suggestion (`Insert section "<Name>"`). They come from `RootSession.fixesIn` over the
  current text, so any `.md` file the bundle loads has them, a concept or not (`fixesIn` is
  empty for a link and for a file the bundle does not load). A sent
  diagnostic is known by code and message as it was published (through `untrustedLine`
  for a bundle that is not the project's own; the `(found at depth N)` clause of a
  missing section is left out), then by where it starts. One that starts nowhere known
  is matched only when it is the one finding of that code and message. Each fix is
  offered once. In a read-only bundle it is disabled with `readOnlyReason`
  (`__test__/features/fixActions.test.ts`, `insertSection.test.ts`).
- The fix, fix-all and suppress actions are also given in an open document of the repository scope
  (`CodeActionOptions.outside`), except that an `.mdx` file has no suppress action.
- **Fix all** (`source.fixAll.okfit`), only when `context.only` names the kind or a prefix of
  it: the engine's `planFixes` over `fixesIn`, safe fixes only, as one edit; none when they
  never settle.
- **Suppress quick fixes** (`suppressActions`, last in the answer). For each
  lint code among the request's diagnostics, in any open `.md` file of a loaded
  bundle: `Suppress <code> on this line` (one per code and line) and `Suppress
  <code> in this file`, kind `quickfix`, never preferred, computed apart from
  `editTarget`. `features/suppressEdits.ts` tries the edit and gives none when
  the re-read text lacks the comment or a block changed. Only the second for an
  `index.md`, a `log.md`, the frontmatter or an empty range at 0:0. Read-only:
  disabled with `readOnlyReason` (`__test__/features/suppressActions.test.ts`,
  `suppressEdits.test.ts`).
- **Quick fixes.** On a `status-missing` diagnostic (same shape check):
  `Set status: draft`
  (`isPreferred`) and `Set status: stable`, kind `quickfix`, each carrying
  that diagnostic. Offered wherever the request range sits (the client only
  sends an overlapping diagnostic), unless `context.only` excludes
  `quickfix`.
- **Verified-drift quick fix.** On a `verified-drift` diagnostic (same shape
  check): a preferred `Re-verify as <actor>` quickfix, the same edit as Mark
  verified. When it is offered the identical `Mark verified by <actor>` action
  is skipped; with the lint off (no diagnostic) only `Mark verified` appears.
  A `resource-changed` diagnostic offers the same.
- **A verify action on a concept that cites something carries a command, not an edit.** Its digests of the cited files are
  read when it is chosen (`features/commands.ts`), because a client asks for code actions at each cursor move. What
  was not recorded is one `window/showMessage`. A concept that cites nothing keeps its embedded edit.
- **Status actions** (kind `okfit.status`): `Set status: <status>` for each
  status the raw frontmatter `status` is not already -- all three when there
  is no explicit status, so an implicit `stable` can be made explicit -- in
  `Status`'s literal order, minus any a quick fix already offers.
- **Verify action** (kind `okfit.verify`): `Mark verified by <actor>` when
  the actor resolves and `verifiedTextEdits` succeeds (never on a draft or
  deprecated concept, nor one whose `generated.at` is after now).
- **Disabled verify action** (kind `okfit.verify`, no `edit`, no `command`):
  only when the client sent `textDocument.codeAction.disabledSupport: true`.
  `serve` reads it once in `onInitialize` into `capabilityBox` and passes
  `{ disabledSupport: () => capabilityBox.disabledSupport }` as
  `registerCodeActions`'s `CodeActionOptions`. With the
  actor resolved, the `okfit.verify` kind offered and no Re-verify quick fix
  offered, an unknown status (`UnknownStatusCannotBeVerified`)
  or a `NotCurrent` failure from `verifiedTextEdits` (stable) or
  `verifiedStableTextEdits` (draft, the combined title) returns the action
  with the same title and `disabled.reason` = `describeFailure(failure)`.
  Any other failure still omits it; without `disabledSupport` the set is
  exactly the one above.

The status and verify actions are offered only when `params.range`
intersects the frontmatter block (opening fence through closing fence) or
`context.only` names their kind (hierarchically: `okfit` names both); a
cursor in body prose gets no lightbulb and spawns no git subprocess. The
actor is resolved at most once per request and cached per `SessionHandle`
in the feature's own `WeakMap` -- a changed entry installs a fresh
handle, so it gets a fresh lookup. A failed resolution is not cached (fixing
git identity takes effect on the next request) and is logged at `logDebug`
once per handle, never to stdout. `registerCodeActions` requires `Git` in
its own `R`; it captures its context once, the same pattern
the registry (`session/roots.ts`) uses, so the handler passed to `transport.onRequest`
itself needs none.

## Read-only bundles

An edit is applied by the client, so access is enforced by what the server
offers: a bundle whose access is `read` gets no code action or quick fix (a
client with `disabledSupport` gets a disabled one naming why), and every command
re-checks through `writeRefusal` before it computes an edit.

## Commands

`registerCommands` (`src/features/commands.ts`) wires `workspace/
executeCommand` onto the transport for the seven ids `features/names.ts`'s
`OKFIT_COMMANDS` advertises. The ids live under `okfit.lsp.` on purpose:
`vscode-languageclient` registers every advertised id as a VS Code command,
so an id a client extension also contributes (the okfit extension's own
`okfit.setStatus`/`okfit.markVerified`) makes client initialization throw
"command already exists" -- never advertise an id a client might own. Like `registerCodeActions`, it requires `Git` in
its own `R` and captures its context once, so the handler passed to
`transport.onRequest` itself needs none. Each command's `arguments` (an
`ExecuteCommandParams.arguments` array, positional by index) is decoded
through a small `Schema.Tuple`; a decode failure fails with an `LspError`
naming the expected shape (`-32602`), and an unrecognized command id fails
naming it (`-32601`).

- **`okfit.lsp.setStatus`** -- args `[uri, status]`
  (`Schema.Tuple([Schema.String, Status])`). Resolves the `EditTarget`
  (the open buffer, else the loaded file; `NotAConcept` otherwise), computes
  `statusTextEdits`, sends it as a `versionedEdit` to the client with `transport.sendRequest<ApplyWorkspaceEditParams,
  ApplyWorkspaceEditResult>("workspace/applyEdit", { label, edit })`, and
  answers the client's own `ApplyWorkspaceEditResult` verbatim -- a `{
  applied: false, failureReason }` the client returns is not an `LspError`,
  only a transport failure of that request is (`sendRequest`'s own
  contract). An `EditFailure` from `statusTextEdits` fails as an `LspError`
  whose message is `describeFailure(failure)`, under `-32803` ("request
  failed").
- **`okfit.lsp.markVerified`** -- args `[uri]` (`Schema.Tuple([Schema.String])`).
  Same `workspace/applyEdit` round trip, over `verifiedTextEdits(target,
  actor, now)` with the actor from `resolveActor` (uncached: an explicit
  command always reads git afresh) and `now` read once per request with
  `DateTime.now`. The draft, deprecated and already-verified checks read the same
  current text, so a second quick Mark verified sees the first's entry once
  the client has applied it.
- **`okfit.lsp.verifyAndMarkStable`** -- args `[uri]`. A draft's combined
  verify-and-promote: `verifiedStableTextEdits(target, actor, now)` (refuses an unknown status with `UnknownStatusCannotBeVerified`; wrapping
  `FrontmatterEdits.verifiedWithStatus`) sent as one versioned `applyEdit`,
  labeled "Mark verified and stable". Fails `NotADraft` for any other status,
  `NotCurrent` when `now` is before `generated.at`, and `AlreadyVerified` when the actor has already attested. The matching code
  action (`Mark verified by <actor> and set status: stable`, kind
  `okfit.verify`) is offered only on a draft.
- **`okfit.lsp.applyMigrationFix`** -- args `[uri, kind]` (`kind` is
  `okf-version` or `root-relative-path`). The quick fix for a fixable
  `migrate` diagnostic: one `quickfix` per fix kind, carrying this command and
  no edit, because a command's `workspace/applyEdit` is versioned and a code
  action's edit is not (so the server still writes nothing: the client applies
  every edit). It records the open buffer's version, schedules an `edit`
  revalidate and settles it (`RootSession.planMigration` loads its own bundle
  afresh through the overlay, so it does not depend on that revalidate), then
  plans that one file and kind over the open buffers. The command runs one at a
  time per server, from that revalidate through the client's applyEdit answer. A refusal for the file fails with the engine's reason through `migrationRefusalText`, which names no CLI flag (a link out
  of the bundle, a file changed since the load, the version fix withheld while a
  root-only reference remains), "nothing left to fix" fails when the plan has no
  edit, and a bundle that already reads as OKF 0.3 fails "the bundle already
  reads as OKF 0.3; nothing to migrate". A buffer version that moved while the
  fix was planned fails "the document changed while the fix was planned"
  instead of overwriting it. The edit is one `LspEdit.replacement(before, after)`
  (`@effected/lsp`: the minimal range, never splitting a surrogate pair or a `\r\n`; none for identical texts), with `before` the open
  buffer or the plan's own text of the file, and `after` put on the same BOM
  footing, so a BOM is neither covered nor doubled. The quick fix is offered in
  any bundle file, a concept or not, and a concept whose integrity is `current`
  gets `(then re-verify)` in the title, since rooting a link changes content a
  human verified. It is per file; the bundle-wide one is `applyMigrationFixes`, below.
  The editor applies only the plan-time guards: the client performs the write,
  so the engine's write-time recheck does not run. An open buffer is protected
  by the versioned edit (a stale version is refused by the client). An unopened
  file has no version, so the command re-reads it (confined, BOM dropped) after
  planning and refuses with "the file changed on disk while the fix was planned;
  try again" if it differs from the text the plan used. The version fix is
  refused at plan time until every path fix has landed.
- **`okfit.lsp.applyMigrationFixes`** -- args `[uri]`, any file of the bundle. Every safe fix of the bundle as one `workspace/applyEdit`, the version's entry last, in the same one-at-a-time line. Behind the source action of kind `source.okfit.migrate` (`migrateBundleActions` in `actions.ts`), offered only when `context.only` names it. Each planned file goes through `fileRefusal` first (one held file stops the run, as `guardFiles` does in the engine), then its buffer or disk text must equal the plan's `before`; a file that differs is left out and the version with it. What was left out goes to `window/showMessage`; with nothing to send the command fails with those reasons.
- **`okfit.lsp.revalidate`** -- args `[rootUri?]`, an optional single-string
  tuple (`Schema.Tuple([Schema.optionalKey(Schema.String)])`) so the client
  may send `[]` or omit `arguments` entirely. `rootUri` present: schedules a
  `full` revalidate (`handle.scheduler.schedule("full")` then `.settle`, the
  same warm-up path `okfit/concepts` uses) on the one live session whose
  `handle.bundleRoot` matches it (`LspUri.toPath`), or none when no session
  matches. `rootUri` absent: every live session (`registry.sessions`).
  Answers `{ roots }`, the revalidated sessions' `bundleRoot`s as `file:`
  URIs (`LspUri.fromPath`) -- `{ roots: [] }` for an unmatched `rootUri` or no live
  sessions. A revalidate that changes nothing in a session's diagnostic set
  still fires `okfit/bundleChanged` (`reason: "revalidated"`, same rule as
  every other revalidate) even though no `textDocument/publishDiagnostics`
  follows it, since `onRevalidate`'s publish step only republishes a file
  whose set actually changed.
- **`okfit.lsp.refresh`** -- the same args, answer and revalidate as
  `okfit.lsp.revalidate`, after `handle.session.requestRefresh()`: the window
  (`session/window.ts`) keeps the roots that asked in a set, and the next `full`
  `revalidate` of the root takes the request (an `edit` one leaves it) and
  dispatches the event with `refresh: true`, so every opaque check and every check
  that requires git or disk runs again once; a folder operation (`resolve`, `remove`, `configChanged`) forgets the request of a root the engine no longer knows. The request is the window's, not the handle's, so a change of the
  root's entry between the command and the revalidate does not lose it. The
  scheduler is not involved: a refresh and a plain `full` that coalesce run one
  revalidate, which refreshes.

`registerCommands` is registered on `transport` after `registerCodeActions`
in `server.ts`.

## Inlay hints

`registerInlayHints` (`src/features/inlayHints.ts`) wires `textDocument/
inlayHint` onto the transport, answering from the requested file's owning
session's last-loaded concept via `edits.ts`'s `conceptSnapshot` -- same
posture as hover, navigation and code actions: a missing session, an
unloaded bundle, a non-`file:` URI, or a path outside every bundle root all
answer `[]`, never a hang.

Up to two hints per concept, both computed by the pure `hintsFor(concept,
now)` (tested with no harness) before
either is positioned against a document:

- A trust/staleness hint, labeled `unverified`, `machine-confirmed`, or
  `human-reviewed by <by>` naming the newest *current* (OKF 0.3 §5.3, `Derive.currentVerifications`)
  `verified[]` entry whose `by` starts with `human:` (greatest `at`) -- `Derive.trustTier`'s own
  three-way split, with the human-reviewed case's actor resolved here since
  the derivation itself only reports the tier. `· stale` is appended when
  `Derive.isStale(concept.frontmatter, now)`. `· drifted` is appended when the
  concept's integrity is `drifted` (a human verified it and the content changed since). Anchored on the `status`
  field's own value when the frontmatter carries an explicit `status` key,
  else on `type`'s (every concept has one, and `Derive.status`'s `"stable"`
  default when `status` is absent leaves nothing else to anchor on). A
  `status` outside the vocabulary (`Derive.status` is `unknown`) still
  anchors on `status`, and its label opens `not a recognised status ·`
  before the trust parts; a `null`, `""`, `[]` (an empty list) or absent `status` is not
  unknown and stays on `type`.
- A `generated.at` age hint, only when `generated.at` is set: `today` under
  one whole day old, `1 day ago`, else `N days ago` -- whole days between
  `generated.at` and `now`, floored (the same `DateTime.toEpochMillis`
  arithmetic `Derive.staleReport` uses).

`registerInlayHints` resolves each hint's position by re-running
`DiagnosticRange.forFrontmatterPath` against the live document with the same
path `hintsFor` named, then takes `toLspRange(...).end` -- the label reads
immediately after the value, `kind: INLAY_HINT_KIND_TYPE`, `paddingLeft:
true`. When that lookup cannot locate the named leaf and falls back to the
whole frontmatter block (a flow-mapping document, say, whose per-key lookups
all fail), the hint is dropped rather than mis-anchored at the block's own
end -- detected by comparing the resolved range's `offset`/`length` against
`forFrontmatterPath(document, [])`'s.

`registerInlayHints` is registered on `transport` after `registerCommands`
in `server.ts`.

## The transport seam

Features code against `LspTransportShape` (`src/protocol/LspTransport.ts`),
never the library. Its eight members:

- `onInitialize`, `onInitialized`, `onShutdown` -- the lifecycle hooks.
- `onRequest(method, handler)` -- an `LspError` failure is answered as a
  JSON-RPC error with the error's `code` and `message`; a defect as `-32603`.
- `onNotification(method, handler)` -- a defect is reported to the client
  as a `window/logMessage` error, never to stdout.
- `sendNotification` -- a send on a closed connection is dropped.
- `sendRequest` -- a JSON-RPC error answer fails with an `LspError`.
- `listen` -- starts reading and resolves with a `ListenOutcome` when the
  connection ends. Call once.

`ListenOutcome.reason` is `"exit"` (the client sent `exit`) or `"closed"`
(the input stream ended first); `shutdownReceived` says whether `shutdown`
came before. A transport never exits the process: the caller maps the
outcome to an exit code. Registration is not order-sensitive; a handler
registered after `listen` still answers.

The reference transport, given `streams`, builds the connection on the
library's server core (`createConnection(factory, watchDog, features)` from
the root entry) with its own watchdog, because the library's node entry
calls `process.exit` after any `onExit` handler and on raw-stream
`end`/`close`. Without `streams` it falls back to the node entry's argv
handling and that exit behaviour; `main.ts` passes `process.stdin` and
`process.stdout` as `streams`.

**Input end and the drain.** `vscode-jsonrpc` decodes and dispatches
buffered frames asynchronously, so the input's `end` can arrive before the
messages it delivered are dispatched. The library's reader therefore reads a
transport-owned `PassThrough`: the input is piped into it with
`{ end: false }`, and on the input's first `end` or `close` the transport
writes one frame of the reserved notification `okfit/$inputEnded`, then
ends it. The reader's decode queue and the connection's message queue are
both FIFO, so that notification is dispatched after every earlier message;
an `exit` among them has already resolved `listen` with `"exit"`. Its
handler waits for the handler `FiberSet` to empty, then for every earlier
message's processing to settle (tracked through the connection's
`messageStrategy`, which covers a request's response write) and for the
transport-owned writer's outstanding writes, bounded by
`WRITE_SETTLE_TIMEOUT` (2 s default), and resolves `"closed"`. `exit` itself
does not wait: with the library's default unlimited parallelism the queue
dispatches `exit` without waiting for an earlier `shutdown`'s reply, so a
client that does not wait for that reply may not get it. The sentinel's
params carry a token minted per transport, so a client sending
`okfit/$inputEnded` itself is ignored. An input that ends in the middle of a
frame swallows the sentinel into that frame, so `SENTINEL_FALLBACK_TIMEOUT`
(2 s default) after the input ends the same drain runs without it; the
sentinel's arrival cancels the fallback. Both bounds are injectable through
`ReferenceTransportOptions.drain` (`{ fallback, writeSettle }`); `main.ts`
passes nothing, so both stay at their defaults, and the truncated-frame case
in `__test__/protocol/reference.test.ts` passes a short `fallback` so the
suite does not wait out the production bound. The
`PassThrough` is built with `emitClose: false`, so the reader never marks the
connection Closed and a drained handler can still send; the scope finalizer
interrupts a running drain, unpipes the input, ends the `PassThrough` and
disposes the connection. The reader's partial-message timer is disabled
(`partialMessageTimeout = 0`): on a truncated frame it re-arms forever and
survives `dispose`, keeping the event loop alive. Covered by the one-chunk,
truncated-frame and spoofed-sentinel cases in
`__test__/protocol/reference.test.ts`.

A future Effect-native transport is done when
`__test__/protocol/reference.test.ts` passes unchanged against it.

## The process boundary: `bin.ts` and `main.ts`

`bin.ts` is the shebang entry point, nothing else: imports and awaits
`main()`. `main.ts` runs under `ProcessGuard.run` (`@effected/kit/guard`,
itself free of static runtime imports), so `uncaughtException` and
`unhandledRejection` are installed before any dynamic import and a throw
during module evaluation still reaches stderr. Its policy is `exitBeforeConnect`
for both events, the same as `packages/mcp/src/main.ts`: a stray error before
the transport is up exits `1`; once `guard.markConnected()` has run (right
after `makeReferenceTransport`) it is logged to stderr and the server keeps
serving, because every answer is derived from the bundle on disk and the open
documents and Claude Code does not reliably respawn a server that exits. A
`load()` that rejects is `startup failed`, exit `1`. The reports carry the kit's
fixed wording (`okfit-lsp: uncaughtException (<origin>): ...`).
`OKFIT_LSP_TEST_INJECT_CRASH=<load|connected|signal>:<kind>` is parsed by
`ProcessGuard.parseInjectCrash` into the guard's `injectCrash` (`signal` raises the crash on `SIGUSR2`, so a test picks the
moment; POSIX only); only `__test__/e2e/crash-guards.e2e.test.ts` and `__test__/e2e/telemetry.e2e.test.ts` set it. `main.ts`
owns everything the package boundary test allows it to: it is the one
file, besides `bin.ts` and `version.ts`'s build-time constant, that reads
`process`.

- **`streams` are mandatory, not optional.** `main.ts` always calls
  `makeReferenceTransport({ streams: { input: process.stdin, output:
  process.stdout } })`. Omitting `streams` falls back to the library's own
  node-entry argv handling, whose `finally` calls `process.exit` itself
  before `listen` ever resolves -- `main.ts` would never get a
  `ListenOutcome` to map to an exit code. `--stdio` on the command line is
  therefore accepted and silently ignored (never read); `--node-ipc`,
  `--socket` and `--pipe`, which only make sense for the library's own argv
  path, are not supported at all.
- **Exit code.** `1` only when the outcome is `reason: "exit"` with
  `shutdownReceived: false`; every other outcome -- `shutdown` then `exit`,
  or the input stream simply closing -- exits `0`. `shutdownReceived` is
  the authority on a clean shutdown; `"closed"` means the input ended with
  no `exit` among the messages it delivered.
- **`LspStdio.launch` and `LspStdio.teardown` (`@effected/lsp`) own the exit.**
  `main.ts`'s program returns `serve`'s `ListenOutcome`, which already has
  the kit's `LspSessionEnd` shape; `NodeRuntime.runMain(LspStdio.launch(program),
  { teardown: LspStdio.teardown(process) })` maps it with `LspStdio.exitCode`
  and ends the process with the code. `teardown` always calls `process.exit`:
  `runMain` itself exits only for a non-zero code or a signal, and a code-`0`
  exit waits on handles that never drain -- `process.stdin`, which the client
  never closes first (the LSP contract: the server terminates itself on
  `exit`), and, when the client passes `--clientProcessId`, the library's
  node entry installs a never-unref'd liveness interval at module load that
  nothing in this package can clear. Covered by the `--clientProcessId`
  case in `__test__/e2e/server.e2e.test.ts`. An interrupt-only exit
  (SIGINT, SIGTERM) maps to `0`. There is no `stdin.unref` and no explicit
  `process.exit` in `main.ts` any more.
- **`process.exit` does not flush.** Writes to `process.stdout` and
  `process.stderr` are asynchronous when they are pipes on macOS, and
  `process.exit` discards any still pending. Anything the client must
  receive has to be written before `listen` resolves: the `"closed"`
  drain waits for the transport's outstanding writes (bounded by
  `WRITE_SETTLE_TIMEOUT`), but `exit` resolves at once, so a response or
  log line still in flight at `exit` can be lost.
- **Logging stays off stdout.** `LspStdio.launch` provides
  `Logger.LogToStderr` around the whole program, and `main.ts` provides
  `Logger.layer([Logger.consolePretty()])`, which honours it. Never swap in
  `consoleJson`, `consoleLogFmt` or `consoleStructured`: they write to stdout
  whatever `LogToStderr` says (wrap one in `Logger.withConsoleError`).
- **A launch failure is reported by the launcher.** `NodeRuntime.runMain`
  logs a failed main fiber on the default logger, outside anything the program
  provides, so a layer that cannot build (a missing `HOME`: `XdgEnvError`)
  would write its report to stdout, the wire. `LspStdio.launch` catches the
  cause inside its own `LogToStderr` provision, logs it on stderr and re-raises
  it marked already reported; `__test__/e2e/crash-guards.e2e.test.ts` launches
  the bin without `HOME` and asserts exit `1`, the report on stderr and an
  empty stdout. Dropping `launch` turns that test red.

## Three test tiers

Classified by filename suffix, as the root `vitest.config.ts` already does:

- `.test.ts` -- in-process against a harness built on `makeReferenceTransport`
  over in-memory streams (`__test__/utils/harness.ts`), no child process.
- `.e2e.test.ts` (`__test__/e2e/`) -- spawns the real built bin,
  `dist/prod/npm/pkg/bin/okfit-lsp.js` (under `SIBLINGS_IMPORT`, which loads its
  `@okfit/*` siblings from their builds through `lib/test/built-siblings.mjs`;
  `OKFIT_E2E_SIBLINGS=source` loads source through tsx), with `--stdio`, framed on
  `Content-Length` through the kit's `LspProcess` (`@effected/lsp/testing`,
  spawned by `__test__/e2e/utils/lspBin.ts`), against a
  hermetic sandbox with the fixture project copied into `cwd`
  (`__test__/e2e/utils/sandbox.ts`). Uses `it.live`, not `it.effect`: the
  exit-code assertions time out against real elapsed time, not the virtual
  clock.
- `.bats` -- the plugin's shell scripts, not this package.

## Rules

- No file under `src/` reads `process` except `bin.ts`, `main.ts` and
  `version.ts` -- `version.ts`'s `process.env.__PACKAGE_VERSION__` is not a
  runtime read at all: the bundler replaces it with a string literal at
  build time (K-32).
- No file under `src/` writes to stdout: no `console.log`/`info`/`debug`/`table`
  anywhere, and no call to `.write` on `process.stdout` outside `main.ts`,
  which only ever passes the stream object itself to `makeReferenceTransport`
  as `streams.output` -- the transport, not `main.ts`, ever writes to it.
- Only `src/protocol/reference.ts`, `src/main.ts` and the type-only
  `src/protocol/types.ts` (created in Task 2) may import from
  `vscode-languageserver*`. A feature imports the seam
  (`../protocol/LspTransport.js`) and the engine, never the library
  directly; a feature that needs a protocol method it does not have adds
  it to the seam first.
- `now` is read once per revalidate at the server boundary (`DateTime.now`)
  and passed into the engine; nothing in the engine reads a `Clock`.
- Effect v4 only, at the version in `catalog:effected`. Consult
  `.repos/effect/packages/effect/src` for what v4 exports; `node_modules`
  wins on disagreement.
- `effected.toml` bundles `./main`, which the bin runs, and leaves the library entry `.` with its imports (`okf/decisions/programs-are-bundled.md`). Its `bundle` list repeats `dependencies`: add a new one to both.
- Relative imports use `.js` extensions; built-ins use `node:`. Type
  imports are separate `import type` statements. TSDoc `@public` on every
  barrel export; an implementation helper shared across files but kept out
  of the barrel is `@internal`. Tab indentation.
- Commits are conventional, DCO signed, and never on `main`.
- Telemetry: `okf/interfaces/telemetry.md` is the contract for OTLP export at the three entry points.
- One kit span per LSP message, at two wrap points only: `withMessageSpans`
  for requests and `initialized`, and `enqueueNotification` in `serve` around
  a queued notification's unit. `textDocument/didChange` is excluded by
  `UNSPANNED_NOTIFICATION`: a keystroke adds no root. Never add a second span
  around the enqueue (it would end before the work began), never a span that
  lives as long as the server or brackets the session, and never put params or
  a request id on a message span: the method name is its one attribute. A
  debounced revalidate stays a root: the scheduler forks its chain with the
  scheduling fiber's parent span omitted, and that stays.
