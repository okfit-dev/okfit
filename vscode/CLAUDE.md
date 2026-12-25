# @okfit/vscode-extension

The `okfit` VS Code extension. Ships a language client for `@okfit/lsp`,
the OKF Concepts explorer tree view, a Language Status item, and the
Validate Bundle and Open Concept commands, bundled by `tsdown` into two
ESM entries: `dist/extension.js` (the extension host process) and
`dist/server.js` (the language server, bundled standalone so the `.vsix`
ships no `node_modules`).

## Layout

```text
src/
  extension.ts         -- the extension host entry: activate/deactivate,
                           built with reactive-vscode
  client.ts             -- startClient: resolves and starts the language
                            client over stdio
  config-glob.ts          -- CONFIG_GLOB: the okfit config-file glob shared
                            by client.ts's watcher and package.json's
                            activationEvents (pinned together by a test);
                            LOCAL_CONFIG_GLOB: the local overrides beside
                            them, watched but not an activation event;
                            MARKDOWN_GLOB: .md, .markdown and .mdx by name, attached to and watched
  resolve-server.ts      -- resolveServer: the pure, priority-ordered
                            server candidate-list builder (per-folder
                            setting, per-folder workspace bin, bundled),
                            gated by minServerVersion -- a workspace
                            candidate running an older @okfit/lsp is dropped
                            and reported in result.outdated; outdatedNotice
                            is the pinned wording for the one dialog
                            client.ts/extension.ts show for it
  versions.ts             -- MIN_SERVER_VERSION: the @okfit/lsp version this
                            extension was built against, injected at build
                            time by tsdown.config.ts
  server-version.ts       -- readWorkspaceServerVersion: the pure
                            @okfit/lsp version-resolution walk over an
                            injected ServerVersionDeps (readFile, realpath)
                            -- direct node_modules/@okfit/lsp/package.json,
                            else the bin's realpath walked up to the nearest
                            package.json, with @okfit/plugin's nested and
                            pnpm .pnpm-sibling @okfit/lsp layouts as
                            fallbacks; client.ts supplies the real node:fs
                            implementations, no vscode import here
  workspace-trust.ts      -- initializationOptionsOf: the `workspaceTrusted` option the client sends at `initialize`; the
                              server holds all path/package profile code while it is `false`. restartOnTrustGrant restarts the
                              client when the user trusts the workspace. package.json declares
                              `capabilities.untrustedWorkspaces` as `limited` with `okfit.lsp.serverPath` restricted, and
                              `resolveServer` returns only the bundled server while the workspace is not trusted
  node-on-path.ts         -- findNodeOnPath: the `node` the bundled server runs on when the host Node is older than 24.11. The
                              kit's `ExecutableLookup` walks PATH (absolute entries only) and refuses a file inside a workspace folder by its own, its
                              directory's or its real path; resolveServer spawns the absolute result from `dist/` and never
                              looks for it in an untrusted workspace; client.ts imports it on demand, as the chunk `dist/node-on-path.js`, so
                              the Effect runtime it brings loads only on such a host (a bare `node` is resolved by the OS, and a workspace can
                              shape that)
  grant-action.ts         -- GRANT_COMMANDS (the allow-list a diagnostic's remedy must equal: `okfit trust`, `okfit trust
                              --foreign-owner`), grantActionFor: the pure decision for the profile-code grant quick fix; the
                              remedy in a `profile-code-skipped` or `markdown-rules-skipped` diagnostic's `data.held` is matched against the two strings and
                              never used as a command. TERMINAL_COMMANDS (the fixed table of what is typed, by runner) and
                              terminalCommandFor/packageManagerOf choose a cell from the folder's lockfile and whether
                              `node_modules/.bin/okfit` exists
  grant-terminal.ts       -- registerGrantAction: the quick fix and its command `okfit.openGrantTerminal`, which opens a
                              terminal in the workspace folder and types the table's command (`pnpm exec okfit trust` where the
                              project installs okfit, else `okfit trust`) without Enter, only in a trusted workspace; it
                              re-checks its arguments (any extension can run a command id)
  debounce.ts             -- createDebouncer: a tiny trailing-edge debounce
                            with no vscode import, used by tree/provider.ts
                            to coalesce a burst of bundleChanged
                            notifications into one refresh
  next-candidate.ts       -- nextCandidate: the pure keep/try-next decision
                            client.ts applies to a started candidate's
                            okfit/concepts capability check
  status.ts              -- statusFor: pure function to the Language
                            Status item's text, detail and severity
  status-picks.ts         -- statusPicks, conceptUriFrom: pure helpers for
                            okfit.setStatus's quick pick and the tree-node-
                            or-active-editor argument resolution both
                            commands share
  save-after-apply.ts     -- saveAfterApply: the pure decision to save a
                            document after the tree/palette edit commands
                            applied (#182), over an injected `open`;
                            finishEditCommand: runEditCommand's post-apply
                            step over injected open/showError/showWarning
  commands.ts             -- registerCommands: okfit.validateBundle,
                            okfit.refresh, okfit.openConcept,
                            okfit.setStatus, okfit.markVerified,
                            okfit.verifyAndMarkStable (these three refuse a
                            read-only bundle's concept themselves),
                            okfit.copyMountCommand
  mount-command.ts        -- mountCommandFrom: `okfit bundles mount <name>` for a
                            tree node, nothing for a name the config's own
                            pattern rejects (a person pastes it in a shell)
  plain-label.ts          -- plainLine: one line, no hidden characters (the
                            kit's UntrustedText.line); plainLabel: that with
                            link and icon markup broken
  notify.ts               -- notify: the only place that raises a
                            notification, always through plainLabel
  server-commands.ts      -- commandSupport: the context keys (hasActions,
                            hasVerifyAndMarkStable, hasRefresh) read from a
                            server's advertised commands; runRefresh:
                            okfit.refresh's logic over injected deps
  serial-queue.ts         -- createSerialQueue: serializes client restarts
  tree/
    model.ts              -- buildTree, contextValueFor and the tree node
                            shapes for the OKF Concepts view: loaded bundles
                            alone, or every declared one (okfit/bundles)
    read-only.ts            -- readOnlyReasonOf, readOnlyReasonFor: whether and
                            why a bundle, or the bundle of a document, is
                            read-only; bundleNameOf
    provider.ts            -- ConceptsProvider: a TreeDataProvider fed by
                            okfit/concepts (and okfit/bundles when the server
                            advertises it), refreshed on okfit/bundleChanged,
                            debounced 250ms trailing (createDebouncer) so a
                            settling multi-root window's burst of
                            notifications coalesces into one request; the
                            first refresh from attach() stays immediate
    is-concept.ts           -- updateIsConcept: sets okfit.isConcept from the active
                            editor and ConceptsProvider.isEditableConcept
    decorations.ts          -- ConceptDecorations: status, stale and drift badges, and the attention count (stale plus drifted)
    wire.ts                 -- the okfit wire types, mirroring @okfit/lsp's
                            without importing it; __test__/wire.test.ts holds
                            each copied interface to the server's source
server/
  main.ts              -- the bundled language server entry: calls
                           @okfit/lsp/main's main() with a Distribution
lib/
  package-vsix.ts       -- runs `vsce package` against a copy of package.json
                            whose name is rewritten to the Marketplace name
                            "okfit" (the workspace name stays
                            @okfit/vscode-extension for pnpm and changesets)
  install-vsix.ts        -- uninstalls then installs okfit.vsix via the
                            `code` CLI, run by the root `vscode:install`
                            script after `vscode:package`
  assert-version.sh      -- asserts a release tag's version matches
                            package.json's version before packaging
```

The Layout tree above is a map, not a substitute for reading source: it
names files and their headline exports, not every symbol. Later tasks
extend this tree; read the file before assuming its export list from this
tree alone.

Tests live in `__test__/`, never in `src/`; see `__test__/CLAUDE.md`.

## Rules

- Everything in `devDependencies`, nothing in `dependencies`, on purpose:
  both bundle entries are self-contained, so `vsce` must never pack a
  `node_modules` dependency.
- `build` (tsdown) bundles `@okfit/lsp` from its `src/` through the
  workspace link, so no package build has to run first.
- `src/tree/model.ts`, `src/tree/read-only.ts`, `src/mount-command.ts`,
  `src/plain-label.ts`, `src/status.ts`, `src/resolve-server.ts`,
  `src/next-candidate.ts`, `src/status-picks.ts`, `src/save-after-apply.ts`,
  `src/server-commands.ts`, `src/debounce.ts`, `src/workspace-trust.ts`,
  `src/node-on-path.ts`, `src/grant-action.ts` and
  `src/server-version.ts` never import `vscode`: each is a pure function
  tested without the extension host (`resolveServer`'s inputs are already
  plain strings, callbacks and a per-folder settings array -- including
  `readVersion`, backed by `server-version.ts`'s `readWorkspaceServerVersion`
  and passed in, not read here -- `nextCandidate` takes a source string and a
  boolean, `statusFor` takes plain data in and returns plain data out, the
  tree model is data shapes only, `status-picks.ts`'s
  `statusPicks`/`conceptUriFrom` take a `Status | undefined`/`unknown`
  argument and plain strings, `createDebouncer` takes a delay and a callback
  tested with fake timers, and `readWorkspaceServerVersion` takes an injected
  `ServerVersionDeps` -- `readFile`, `realpath` -- tested against an
  in-memory file map; `client.ts` supplies the real `node:fs`
  implementations). A file that needs the `vscode` API belongs next to
  these, not inside them.
- `src/tree/wire.ts` copies two things verbatim from `@okfit/lsp`, rather
  than importing the package: the `okfit/concepts`/`okfit/bundles`/`okfit/bundleChanged`
  wire types and method names, and `OKFIT_COMMANDS`
  (`packages/lsp/src/features/names.ts`) -- the `workspace/
  executeCommand` ids (`okfit.lsp.setStatus`, `okfit.lsp.markVerified`,
  `okfit.lsp.verifyAndMarkStable`, `okfit.lsp.revalidate`,
  `okfit.lsp.refresh`) the extension
  checks the server advertises before enabling `okfit.setStatus`/
  `okfit.markVerified`/a real `okfit.validateBundle` (`okfit.hasActions`).
  `okfit.lsp.verifyAndMarkStable` and `okfit.lsp.refresh` are newer than the
  rest and gate `okfit.verifyAndMarkStable` and `okfit.refresh` on their own
  `okfit.hasVerifyAndMarkStable` and `okfit.hasRefresh` keys, so a server
  that predates either leaves the other actions enabled
  (`server-commands.ts`'s `commandSupport`). The server's ids must never equal a command this
  extension contributes: `vscode-languageclient` registers every advertised
  id itself, and a duplicate throws "command already exists" during client
  initialization. `__test__/manifest.test.ts` guards it.
- A bundle's name, purpose, description and directory, a concept's title and
  type, and any server message that quotes them are another repository's text.
  Show each through `plainLine` in a tree item and `plainLabel` in a status item
  or quick pick, raise notifications only through `notify`, and never put one in
  a `MarkdownString` or a command. Raw roots, ids and URIs identify, never show.
- Everything the extension needs at runtime is bundled; nothing is read
  from `node_modules` at activation. `vsce package` is always run
  `--no-dependencies` (`lib/package-vsix.ts:13`) -- both `dist/extension.js`
  and `dist/server.js` are self-contained `tsdown` bundles (`dist/extension.js` with the chunks beside it), so a
  `node_modules` dependency packed alongside them would be dead weight at
  best and a version-skew bug at worst.
- The `package` script (`lib/package-vsix.ts`) is the only place the
  Marketplace name `okfit` is written; `vsce publish --packagePath` reads
  the name from inside an already-built `.vsix`, so the rewrite never
  needs to run twice for one artifact.
- `.vscodeignore` is allow-list form: everything is excluded unless
  explicitly named. Adding a new bundle entry or asset means adding a line
  here too.
- The workspace root's `pnpm-workspace.yaml` disables the postinstall
  scripts of `@vscode/vsce-sign` and `keytar` under `allowBuilds`
  (`pnpm-workspace.yaml:6-8`) -- the repository's YAML formatter strips
  standalone comments from that file, so the rationale lives here instead:
  `vsce publish` only invokes its signing postinstall when `--sign-tool`
  is passed, which the `VS Code Marketplace` workflow never does; `keytar`
  is an optional credential-store dependency of `vsce` this repository
  never uses (publishing runs through Azure workload identity federation
  or a `VSCE_PAT` secret, never an interactive credential store).
- Relative imports use `.js` extensions; built-ins use `node:`.
- Commits are conventional, DCO signed, and never on `main`.

## Commands

```bash
pnpm --filter @okfit/vscode-extension build     # tsdown: dist/extension.js, dist/server.js
pnpm --filter @okfit/vscode-extension package   # vsce package --no-dependencies -> okfit.vsix
pnpm --filter @okfit/vscode-extension types:check
```

The F5 debug path (launching the "Run okfit extension" configuration) and
the packaged-build smoke test are in `README.md`.

See [VS Code Extension](../okf/modules/vscode-extension.md) for the full
Module concept: server resolution, views and commands, and the
publishing Runbook.
