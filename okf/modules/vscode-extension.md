---
type: Module
title: VS Code Extension
description: The okfit VS Code extension -- a language client for @okfit/lsp plus a concept explorer, Language Status item and commands, publishable to the Marketplace and Open VSX (first release pending).
status: draft
resource: ../../vscode
x-okfit-kind: plugin
tags:
  - dx
  - release
generated:
  by: okfit/claude-code
  at: 2026-12-27T10:46:59Z
x-okfit-integrity:
  generated:
    body: 6fac52bb876f318e
---

# VS Code Extension

## Purpose

`@okfit/vscode-extension` (Marketplace id `okfit`, publisher `okfit`) is an
editor extension, not an agent plugin: it runs inside VS Code's extension
host and talks to a human through views, a status item and commands, where
[AI Plugins](ai-plugins.md) runs inside an agent host and
talks to a model through hooks and MCP tools. It lives at the workspace
root under `vscode/`, sibling to `packages/*` and `plugin`
rather than inside either — see [The VS Code extension lives at vscode/,
not under plugins/ or
packages/](../decisions/vscode-extension-location.md). It wraps
[LSP](lsp.md)'s `okfit-lsp` server: diagnostics, hover, navigation and
workspace symbols come from the language client VS Code already knows how
to render; the concept explorer, Language Status item and commands are
this extension's own additions over `okfit-lsp`'s protocol extensions
(`okfit/concepts`, `okfit/bundles`, `okfit/bundleChanged` — see [LSP](lsp.md)'s Custom
methods).

## Layout

- `src/extension.ts` -- the extension host entry, built with
  `reactive-vscode`'s `defineExtension`: builds the file-decoration
  provider and Language Status item once per activation, starts the
  language client, feature-detects `experimental.okfitConcepts` on the
  started client before building the `ConceptsProvider` tree and its
  `TreeView` (Views and commands below), wires `updateStatus` to the
  active-editor and diagnostics events (normalizing `bundle.rootUri`
  through `vscode.Uri` before comparing it against `document.uri`), and
  serializes every client restart -- including the first `start()`, whose
  restart triggers (an `onDidChangeConfiguration` listener for an edit to
  `okfit.lsp.serverPath` on any folder, and an `onDidChangeWorkspaceFolders`
  listener) are all registered before it runs -- and the final stop on
  deactivation, through one `SerialQueue` (`vscode/src/serial-queue.ts`) so
  overlapping `stop()`/`start()` calls can never leak a client. A restart
  also disposes the outgoing client's two `FileSystemWatcher`s
  (`stopQuietly`), since `LanguageClient` never adopts them for disposal
  itself (Server resolution below).
- `src/client.ts` -- `startClient`: builds the per-folder candidate list
  with `resolveServer` (below), then tries each candidate in order --
  starting it, checking `experimental.okfitConcepts`, and falling through
  to the next candidate on a `"workspace"`-sourced candidate that starts
  without that capability or throws on `start()` (`src/next-candidate.ts`'s
  `nextCandidate` makes the capability half of that call, as a pure,
  separately tested decision) -- so a stale `okfit-lsp` in one folder's
  `node_modules/.bin` never wins for every folder in the window. A
  `"setting"`-sourced candidate is the user's explicit choice and is kept
  regardless of the capability check; only the last candidate's `start()`
  failure surfaces as an error dialog with an "Open Output" action. Each
  attempt builds its own pair of `FileSystemWatcher`s (Server resolution
  below) and disposes them itself on that attempt's failure or
  fall-through, since `vscode-languageclient` only adopts a raw
  `synchronize.fileEvents` watcher's event listeners for disposal, never
  the watcher object itself, and only after a successful `start()`. Returns
  the started `LanguageClient`, the resolved `ServerLaunch`, and those
  watchers together, so the caller can feature-detect
  `experimental.okfitConcepts`, log which source and target were actually
  used, and dispose the watchers whenever it later stops the client.
- `src/next-candidate.ts` -- `nextCandidate`: the pure `"keep"` /
  `"try-next"` decision `client.ts` applies to a just-started candidate's
  capability check (Server resolution below).
- `src/config-glob.ts` (`vscode/src/config-glob.ts:1-7`) -- `CONFIG_GLOB`:
  the okfit config-file glob shared by `client.ts`'s file-system watcher
  and the extension manifest's `activationEvents`, pinned together by
  `__test__/manifest.test.ts` so the two can never drift apart silently.
  `LOCAL_CONFIG_GLOB` is the git-ignored override beside each config file
  (`okfit.local.toml` and its two other spellings): `client.ts` watches it too, so
  the language server reloads when it changes, but it is not an activation event,
  since a project with only a local file has no config to activate on.
  `MARKDOWN_GLOB` names `.md`, `.markdown` and `.mdx` files: the client attaches to and watches them by name, because an editor may give the last two another language. The server says nothing of one that no config takes in.
- `src/resolve-server.ts` -- `resolveServer`: the pure, priority-ordered
  candidate-list builder plus the bundled launch's own host-Node check
  (Server resolution below).
- `src/node-on-path.ts` -- `findNodeOnPath`: finds, with the kit's `ExecutableLookup`, the `node` the
  bundled server runs on when the host Node is too old (Server resolution below). `client.ts` imports it on
  demand, so it is its own chunk (`dist/node-on-path.js`) and the Effect runtime it brings loads only on such a host.
- `src/grant-action.ts` and `src/grant-terminal.ts` -- the quick fix on a
  `profile-code-skipped` diagnostic (Views and commands below): `grantActionFor` is the pure
  decision over the diagnostic's `data.held.remedy`, `registerGrantAction` registers the code
  action provider and its command.
- `src/status.ts` (`vscode/src/status.ts:19-30`) -- `statusFor`: pure
  function from the active document's URI, the last `okfit/concepts`
  result and the workspace's current diagnostics to a `StatusView` (text,
  detail, severity), or `undefined` when no live bundle owns the document.
- `src/commands.ts` (`vscode/src/commands.ts:6-23`) -- `registerCommands`:
  the commands under Views and commands below.
- `src/mount-command.ts` -- `mountCommandFrom`: the text Copy Mount Command puts on
  the clipboard, or nothing for a name a config would not accept.
- `src/plain-label.ts` -- `plainLine`: another repository's text as one line without
  hidden characters (the kit's `UntrustedText.line`); `plainLabel`: the same with links
  and icons broken, where VS Code parses text (a status item, a notification, a quick pick).
- `src/notify.ts` -- the only place that raises a notification, always through `plainLabel`.
- `src/serial-queue.ts` -- `createSerialQueue`: a one-at-a-time async run
  queue, the mechanism behind the no-overlapping-restarts rule above.
- `src/tree/` -- the OKF Concepts explorer: `model.ts` (`buildTree` and the tree
  node shapes), `read-only.ts` (whether and why a document's bundle is read-only),
  `provider.ts` (`ConceptsProvider`, a `TreeDataProvider` fed by
  `okfit/concepts` and refreshed on `okfit/bundleChanged`),
  `is-concept.ts` (`updateIsConcept`, which sets `okfit.isConcept`),
  `decorations.ts` (`ConceptDecorations`, a `FileDecorationProvider` for
  status, stale and drift badges), `wire.ts` (the `okfit/concepts` and `okfit/bundles` wire types,
  mirroring `packages/lsp/src/features/concepts.ts` and `bundles.ts`
  without importing `@okfit/lsp` itself, since the client only ever
  receives this shape over JSON-RPC).
- `server/main.ts` -- the bundled language server entry: calls
  `@okfit/lsp`'s `main`'s program with a `Distribution` shaped for the
  extension host.
- `lib/package-vsix.ts` (`vscode/lib/package-vsix.ts:1-21`) -- runs `vsce
  package --no-dependencies` against a copy of `package.json` whose `name`
  is rewritten to the Marketplace name `okfit` (the workspace package stays
  `@okfit/vscode-extension` for pnpm and changesets); the only place that
  rewrite happens, since `vsce publish --packagePath` reads the name from
  inside an already-built `.vsix`.
- `lib/assert-version.sh` (`vscode/lib/assert-version.sh:1-18`) -- asserts
  a release tag's version matches `package.json`'s `version` before the
  publish workflow packages anything.

The Layout tree above is a map, not a substitute for reading source: it
names files and their headline exports, not every symbol.

## Server resolution

One language client serves every workspace folder (VS Code's own
multi-root guidance), so `resolveServer` returns a priority-ordered
candidate list rather than a single answer -- `client.ts`'s `startClient`
tries each in turn:

1. Every folder's `okfit.lsp.serverPath`, a resource-scoped setting read
   per folder with `vscode.workspace.getConfiguration("okfit.lsp",
   folder.uri)`, if set and the path exists, in window order
   (`source: "setting"`; a missing path adds one note and is skipped
   without blocking another folder's setting), deduped by real path so two
   folders pointed at the same server -- the same literal setting value, or
   two paths that resolve to the same on-disk binary -- only candidate
   once.
2. Every folder's `<folder>/node_modules/.bin/okfit-lsp` that exists, in
   window order, deduped by real path so two folders that resolve to the
   same on-disk server (a symlink, or one nested inside the other) only
   candidate once (`source: "workspace"`), and version-gated: `client.ts`'s
   `readWorkspaceServerVersion` resolves the folder's `@okfit/lsp` version
   from disk without spawning it (`node_modules/@okfit/lsp/package.json`
   directly, or, when the bin resolves to `@okfit/plugin`'s own re-export,
   that package's nested or pnpm-sibling `@okfit/lsp`); `resolveServer`
   drops a candidate whose known version is older than
   `minServerVersion` (`MIN_SERVER_VERSION`, `src/versions.ts` --
   `@okfit/lsp`'s version at the extension's own build time, injected by
   `tsdown.config.ts`) into `result.outdated`, an unknown version is kept
   (the capability check below still protects it). This exists because an
   owner's large multi-root window (18 folders) used to spawn every one of
   13 older workspace `okfit-lsp` binaries in turn, run the handshake, see
   no capability, and move on -- roughly 7 seconds before the bundled
   server it needed all along ever started.
3. The server bundled into the extension itself, `dist/server.js`, built
   from `server/main.ts` -- always available, no installation required;
   always the last candidate, so the list is empty only when the host Node is older than 24.11 and no safe `node` exists
   (below), in which case no server starts and the extension says so.

In a workspace that VS Code has not trusted (restricted mode), sources 1 and 2 are not candidates: both
are code the repository's author could have put there, so `resolveServer` takes `trusted`
(`vscode.workspace.isTrusted`, read at every start) and returns only the bundled server, without
looking at the folders at all. `package.json` also lists `okfit.lsp.serverPath` in
`capabilities.untrustedWorkspaces.restrictedConfigurations`, so VS Code ignores a workspace's value
of it until the workspace is trusted. Trusting the workspace restarts the client (`restartOnTrustGrant`),
which resolves again and now sees all three sources.

When `resolveServer` drops at least one source-2 candidate, `extension.ts`
shows one `window.showInformationMessage` per window per activation
(`outdatedNotice`, `resolve-server.ts` -- the pinned wording), with a "Show
folders" action that logs the dropped folders and their versions to the
"okfit" output channel and reveals it; a later restart within the same
activation that resolves the same outdated folders again does not reopen
the dialog. The source-1 setting is exempt from this gate -- it is the
user's explicit choice, same as it is exempt from the capability check
below.

`startClient` starts the first candidate and, after `start()`, checks
`initializeResult?.capabilities.experimental?.okfitConcepts === true`.
`nextCandidate` (`src/next-candidate.ts`) makes the keep-or-fall-through
call: a `"workspace"`-sourced candidate without that capability -- a
different folder's older `okfit-lsp`, predating the concept explorer --
is stopped and the next candidate tried; a `"setting"`-sourced candidate
is the user's explicit choice and is kept regardless, leaving the
existing `okfit.serverTooOld` UI to show. A candidate whose `start()`
itself throws is logged and abandoned the same way, in favor of the next
one. Only the last candidate's outcome is final: a missing capability is
kept as-is, and a thrown error surfaces as the one error dialog with an
"Open Output" action.

Sources 1 and 2 always launch as a `command` over stdio, no PATH Node
required. Source 3 is not launched unconditionally in-process: `@okfit/lsp`
declares `engines.node >=24.11.0` (`BUNDLED_NODE_FLOOR` in
`resolve-server.ts`), and `engines.vscode: ^1.100.0` (`vscode/package.json`)
admits extension hosts whose own Node predates that -- older VS Code
releases before their host Node reached 24.11, and forks such as VSCodium
or Cursor that lag upstream -- without verifying them, since only VS Code
1.138 (Node 24.18.1 / Electron 42.10.0) has actually been probed.
`resolveServer` compares the host Node it is given (`process.versions.node`,
passed in as `hostNode` -- a pure `major.minor.patch` numeric comparison, no
dependency) against `BUNDLED_NODE_FLOOR`: at or above it, source 3 launches
as `{ kind: "module" }` in-process (`source: "bundled"`) exactly as before;
below it, it launches as `{ kind: "command", command: <absolute node>, args:
[bundledModule, "--stdio"], cwd: <the extension's dist directory> }` (`source: "bundled-path-node"`), requiring a
Node `24.11+` outside every workspace folder, with a note explaining why. `node-on-path.ts#findNodeOnPath` walks the extension host's own
`PATH` and keeps only absolute entries, because a bare `node` is resolved by the operating system and a workspace can shape what it
finds (a relative or empty `PATH` entry, a `node` file beside the folder); it refuses a `node` whose own, directory or real path lies
inside a workspace folder, one below a directory with a workspace folder's identity (another spelling of it), one with no execute bit and one it cannot read. The server is never started from the workspace folder as its working directory (`vscode-languageclient`
defaults to it), and in an untrusted workspace `PATH` is not read at all: with no safe `node` the extension starts no server and says so, until the
workspace is trusted. The check is made once, before the spawn; a `PATH` entry outside the workspace that other users can write, and a swap
between the check and the spawn, remain, and the `node` found is not version-checked.

`extension.ts` registers two restart triggers before the very first
`start()` runs: an `onDidChangeConfiguration` listener for an edit to
`okfit.lsp.serverPath` on any folder (`client.ts` reads the setting per
folder directly from `vscode.workspace.getConfiguration`, not through a
reactive proxy, so this one listener on the raw event is both necessary
and sufficient -- a second, window-level reactive `watch` over the same
setting used to fire a duplicate restart per edit and was removed), and an
`onDidChangeWorkspaceFolders` listener (a folder added to the window may
bring a better candidate). Both funnel through the same `SerialQueue`, so
editing the setting back, or adding a folder with a newer server, is the
recovery path even for a failed first start. Every restart, and the
extension's own final stop, disposes the outgoing client's two
`FileSystemWatcher`s alongside `client.stop()` (`extension.ts`'s
`stopQuietly`) -- `vscode-languageclient` never takes ownership of a raw
`synchronize.fileEvents` watcher itself, only of the listeners it attaches
to one, so the caller that created the watcher is the only one that can
free it.

## Views and commands

- **OKF Concepts** (`okfit.concepts`, Explorer sidebar, `$(book)` icon,
  starts collapsed) -- `ConceptsProvider` (`src/tree/provider.ts`) groups
  every live bundle's concepts by type, with a numeric attention badge
  (stale plus drifted concepts) per bundle and status decorations (`ConceptDecorations`, where the drift badge `!` outranks stale;
  `src/tree/decorations.ts`) fed by `okfit/concepts` and refreshed on
  `okfit/bundleChanged`, debounced through `src/debounce.ts`'s
  `createDebouncer` (a trailing 250ms window, no `vscode` import, unit
  tested with fake timers): a burst of `bundleChanged` notifications --
  many bundle roots settling at once in a large multi-root window --
  coalesces into one `okfit/concepts` re-fetch instead of one per
  notification. `attach()`'s first `refresh()` bypasses the debouncer, so
  the initial tree populates immediately rather than waiting out the
  window. Built only when the started client's
  `initializeResult.capabilities.experimental.okfitConcepts` is `true`
  (`extension.ts`'s `start`): a resolved `okfit-lsp` published before this
  capability existed -- most likely a workspace's own
  `node_modules/.bin/okfit-lsp`, or an `@okfit/plugin` wrapping it, pinned
  by a lockfile to `@okfit/lsp` `<= 0.2.0` -- would otherwise fail
  `okfit/concepts` with `MethodNotFound`. When the capability is absent the
  extension logs one line naming the resolved source and target, sets
  `okfit.hasBundle` to `false` and `okfit.serverTooOld` to `true` (a second
  `viewsWelcome` entry tells the user to upgrade `@okfit/lsp` or clear
  `okfit.lsp.serverPath`), and skips the tree entirely; diagnostics, hover
  and navigation are unaffected either way, since they come from the
  language client itself.
  From a server that also advertises `experimental.okfitBundles`, each refresh asks
  for `okfit/bundles` too, and the tree has one node per declared bundle, in the
  order of the config (`buildTree`). The node has the bundle's name, not its
  directory's; a read-only bundle has a lock, `read-only` in its description and the
  server's reason in its tooltip, and a bundle that was not checked for secrets has the reason there too, or above the tree when it is the only one and has no node. The bundled server
  [cannot carry the scanner](../limitations/secrets-on-macos.md), so `tsdown.config.ts` leaves it out. A bundle that is not loaded is a leaf with its state
  (`not mounted`, with the reason in its tooltip, `invalid` or `not loaded`), never an error badge ([missing
  mounts](../decisions/missing-mounts.md)). One editable bundle alone still puts its
  type groups at the top. A project's own bundle that is missing is left out, since the
  server lists the default `okf` for a folder that has nothing to do with okfit, and the
  welcome text belongs there. Without the capability, the tree is the one of loaded
  bundles, labelled by directory. A bundle's name, purpose and description come from
  other repositories, and so can its directory's name and a concept's title or type: each
  is shown as one clean plain string, never as a `MarkdownString`. The raw root and URI only
  identify. If `okfit/bundles` fails, the failure is logged and the tree shows the
  bundles that are loaded, with the names and locks `okfit/concepts` gives.
- **No live link in a message.** VS Code makes `[x](command:...)` in a notification a
  clickable command, and a server message can quote a bundle's config, so every message
  goes through `notify`. The language client shows the failure of a command a quick fix
  runs by itself; the `executeCommand` middleware in `client.ts` replaces that, and like
  the library says nothing when the client stopped or its connection closed.
- **No edit in a read-only bundle.** Its concepts have the context value
  `okfit.concept.readOnly`, which no edit entry in `package.json` matches, and
  `okfit.isConcept` is false for its documents, so the palette has none either. The
  handlers of Set Status, Mark Verified and Mark Verified and Stable check again and
  show the server's reason, because a keybinding reaches a handler past a hidden menu.
- **OKF: Copy Mount Command** (`okfit.copyMountCommand`) -- on a not-mounted bundle
  whose checkout okfit manages, copies `okfit bundles mount <checkout>`. The extension
  does not run it: mounting clones a repository. The text is pasted in a shell, so
  `mountCommandFrom` accepts only a name that matches the config's own name pattern and
  copies nothing otherwise. The command is hidden from the palette, which has no node.
- **Allow profile code** (a quick fix, not a contributed command; its command id `okfit.openGrantTerminal` is not in
  `package.json`). A `profile-code-skipped` diagnostic whose `data.held.remedy` is exactly `okfit trust` or `okfit trust
  --foreign-owner` gets the action "Review and allow this repository's okfit code in a terminal...". Running it
  opens an integrated terminal in the workspace folder and types the command without pressing Enter, so the user reads
  what `okfit trust` shows and answers it themselves ([the grant](../decisions/profile-code-grants.md)). Where the folder
  installs okfit (`node_modules/.bin/okfit` exists) the typed text is the project's own invocation, picked from a fixed table by
  its lockfile (`pnpm exec okfit trust`, `npx --no okfit trust`, `yarn okfit trust`, `bunx okfit trust`); otherwise it is the bare
  `okfit trust`. The diagnostic's remedy must equal one of two fixed strings, the typed text is one cell of a fixed table, and
  neither is built from diagnostic text or a workspace file's content; the action is offered, and the command acts, only in a
  trusted workspace and only for a folder that is a workspace folder, and the command re-checks its arguments because any
  extension can run a command id. The extension writes no grant of its own. Where the project does not install okfit, it relies on
  `okfit` being on the terminal's `PATH`.
- **Language Status item** (`okfit.status`) -- one item for the whole
  activation, routed at `NO_BUNDLE_SELECTOR` (a pattern nothing on disk
  matches) when no live bundle owns the active document rather than being
  disposed and rebuilt per document (`vscode/src/extension.ts:17,68-101`);
  its command opens `okfit.validateBundle`. `statusFor`
  (`vscode/src/status.ts`) computes its text (the bundle's name, else its
  directory's, and the profile), detail and severity from the active document's bundle and the workspace's own diagnostics;
  its caller (`updateStatus`) re-parses each `bundle.rootUri` through
  `vscode.Uri` before comparing it against `document.uri.toString()` and
  each diagnostic's `uri`, since `rootUri` is Node's unencoded
  `pathToFileURL` while those are VS Code's own percent-encoded
  `Uri.toString()` -- `statusFor` itself stays pure and only ever compares
  already-normalized strings. The selector is built from
  `vscode.Uri.file(status.detail)` plus a `RelativePattern`, not a raw
  fsPath interpolated into a glob, so it holds on Windows paths and roots
  containing `[`, `{` or `*`.
- **OKF: Validate Bundle** (`okfit.validateBundle`) -- when the started
  client advertises `okfit.lsp.revalidate` (LSP roadmap phase 5), asks the
  server to run a fresh `full` revalidate first over `workspace/
  executeCommand`, then re-requests the concept list and re-publishes the
  tree and status item; an older server that does not advertise it falls
  back to the refresh-only behaviour (`vscode/src/commands.ts`'s
  `useCommand("okfit.validateBundle", ...)`). The client also watches
  every markdown file (`.md`, `.markdown`, `.mdx`) and the okfit config glob
  (`vscode/src/client.ts`'s `synchronize.fileEvents`) and forwards both as
  `didChangeWatchedFiles`, so the server already revalidates on document
  changes and on markdown/config changes made outside an editor. Pull
  diagnostics are not advertised in this release.
- **OKF: Refresh Checks** (`okfit.refresh`, #656) -- asks the server to run
  `okfit.lsp.refresh`, which reruns every opaque check and the checks that
  read git or the disk for the next `full` revalidate, then re-requests the
  concept list (`vscode/src/server-commands.ts`'s `runRefresh`, called from
  `vscode/src/commands.ts`). It has its own context key `okfit.hasRefresh`,
  set from the server's advertised command list (`commandSupport`): the
  Command Palette entry needs `okfit.hasBundle && okfit.hasRefresh` and the
  OKF Concepts view's title bar entry (`navigation@3`) needs
  `okfit.hasRefresh`, so a server that predates the command leaves the other
  actions enabled. A server that is not running, or does not advertise the
  command, is logged rather than shown in a dialog, and the tree is still
  refreshed; a failed request is one error dialog.
- **OKF: Open Concept…** (`okfit.openConcept`) -- a quick pick over every
  concept in every live bundle, opening the picked concept's document
  (`vscode/src/commands.ts`).
- **OKF: Set Status…** (`okfit.setStatus`) -- resolves the target concept's
  URI from the invoking tree node or the active editor
  (`vscode/src/status-picks.ts`'s `conceptUriFrom`), shows a quick pick over
  the statuses the concept is not already in -- all three when it has no
  explicit `status` or one outside the vocabulary (`statusPicks`, `Status`'s own literal order) -- and
  sends `workspace/executeCommand` `okfit.lsp.setStatus [uri, status]`; the server computes the
  edit and applies it through `workspace/applyEdit`, and a `{ applied:
  false, failureReason }` or transport failure surfaces as one error
  dialog (`vscode/src/commands.ts`'s `runEditCommand`). Once the edit is
  applied, `runEditCommand` saves the document (`save-after-apply.ts`'s
  `saveAfterApply`, #182) -- opening it first when it was not in an editor --
  because the server never writes files and these tree/palette entry points
  have no open editor to show a dirty buffer. A lightbulb code action is
  applied by VS Code itself and stays dirty, like any quick fix.
- **OKF: Mark Verified** (`okfit.markVerified`) -- same URI resolution and
  `workspace/applyEdit` round trip, over `okfit.lsp.markVerified [uri]`;
  the server resolves the human actor and computes the edit.
- **OKF: Mark Verified and Stable** (`okfit.verifyAndMarkStable`, #215) --
  the editor half of `okfit verify --stable`: the same round trip over
  `okfit.lsp.verifyAndMarkStable [uri]`, one edit that appends the
  verification and sets `status: stable`, saved after apply like the others.
  It appears in the palette and the tree item context menu (`okfit@1`
  group, not inline), gated on its own context key
  `okfit.hasVerifyAndMarkStable`, set from the server's advertised command
  list, so an older server that lacks the command leaves Set Status and
  Mark Verified enabled.

The extension's own command ids (`okfit.setStatus`, `okfit.markVerified`,
`okfit.verifyAndMarkStable`, `okfit.validateBundle`, `okfit.refresh`, `okfit.copyMountCommand`) and the server's (`okfit.lsp.*`) must never
coincide: `vscode-languageclient` registers every id in the server's
`executeCommandProvider.commands` as a VS Code command, and a duplicate
throws "command already exists" during client initialization, so the
language server never starts. `vscode/__test__/manifest.test.ts` asserts
no id in `vscode/src/tree/wire.ts`'s `OKFIT_COMMANDS` copy appears in
`package.json`'s `contributes.commands`.

The commands above appear in the Command Palette only while a bundle is
live (`okfit.hasBundle`, or `okfit.isConcept && okfit.hasActions` for the
Set Status and Mark Verified commands; Mark Verified and Stable needs
`okfit.isConcept && okfit.hasVerifyAndMarkStable`), and as toolbar actions on the OKF Concepts view's title bar
(`view/title`) or inline actions on a concept tree item (`view/item/
context`, both the `inline` group and the `okfit@1` submenu group) for Set
Status and Mark Verified. `okfit.isConcept` and `okfit.hasActions` are
context keys the extension sets from the active document's bundle
membership and the started client's `executeCommandProvider.commands`
list, so both commands disable themselves against a server that predates
`okfit.lsp.setStatus`/`okfit.lsp.markVerified`, and during a client restart
(`vscode/src/commands.ts`'s `getClient() === undefined` guard logs instead
of showing a dialog).

The root workspace's `vscode:package` and `vscode:install` scripts build
`@okfit/lsp`, build and package this extension (`vsce package
--no-dependencies`), then uninstall and reinstall the resulting `.vsix`
through the `code` CLI (`vscode/lib/install-vsix.ts`) -- the local-install
path a human runs instead of the Marketplace for a same-machine check.

## Distribution

Tag-only, like `plugin/` (`@okfit/ai-plugins`): a merged changeset for
`@okfit/vscode-extension` tags a GitHub release, which the `VS Code
Marketplace` workflow packages and publishes to the Visual Studio
Marketplace and Open VSX, checking for a `VSCE_PAT` secret first and
falling back to Microsoft Entra ID workload identity federation only when
none is set. Procedure, secrets table and dry-run instructions: [Publish
the VS Code extension](../runbooks/publish-vscode-extension.md). This
extension ships in the repository unreleased on this branch, by the
owner's decision; its first Marketplace and Open VSX release, the
publisher registration, the icon and the federation credentials are the
next phase.

The tree model (`src/tree/model.ts`) shows the status the server derived. `normalizeStatus` reads it: a string outside `draft`, `stable` and `deprecated` is `unknown`, shown as `unknown(<text>)` (for the server's own `unknown` the text is `rawStatus`), and a concept summary with no `status` at all, which only a language server older than this field sends, is read as `stable`. That last case is a compatibility shim and not a rule: the extension does not import `@okfit/lsp`, so it cannot ask the server's version of the derivation.

## Not in scope

Phase 6 (this extension) was sequenced before phase 5 (Actions) on
2026-09-23; phase 5 landed the same day and Set Status and Mark Verified
joined this extension in the Views and commands section above. A quick
fix beyond `status-missing`, a batch verify command, and a code lens are
still out of scope, as are completion of link targets and type names,
semantic tokens, and a web extension build, tracked in [An @okfit/lsp
language server and a VS Code extension over the shared
engine](../roadmaps/lsp-server-and-vscode-extension.md).

## Links

- [LSP](lsp.md) -- the `okfit-lsp` server this extension's language client
  runs, and the `okfit/concepts`/`okfit/bundleChanged` protocol extensions
  the tree view and status item consume.
- [Workspace](workspace.md) -- the workspace layout `vscode/` joins.
- [The VS Code extension lives at vscode/, not under plugins/ or
  packages/](../decisions/vscode-extension-location.md)
- [Publish the VS Code
  extension](../runbooks/publish-vscode-extension.md)
- [An @okfit/lsp language server and a VS Code extension over the shared
  engine](../roadmaps/lsp-server-and-vscode-extension.md)
