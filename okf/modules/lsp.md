---
type: Module
title: LSP
description: The okfit-lsp language server, publishing engine diagnostics for a discovered bundle over stdio to Claude Code and any LSP client.
status: stable
resource: ../../packages/lsp
x-okfit-kind: package
tags:
  - architecture
  - dx
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: 535313003516bd93
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: e2d627136008367b
verified:
  - by: human:spencer
    at: 2026-12-29T14:03:46Z
  - by: human:spencer
    at: 2026-12-30T01:29:40Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# LSP

## Purpose

`@okfit/lsp` is the `okfit-lsp` bin: a Language Server Protocol server over
stdio that publishes [Engine](engine.md)'s validate diagnostics for a
discovered OKF bundle into any LSP client, Claude Code included, without a
tool call. The `.md` binding is the client's own registration (the Claude
Code plugin manifest's `extensionToLanguage`); this server answers for
any document under a discovered bundle root. It discovers a bundle per
workspace folder the same way the CLI and MCP server do, and republishes
diagnostics as
documents open, change, save, or close. It
writes nothing to the bundle, ever — the promise [MCP](mcp.md)'s read tools make; the server's one write tool has no editor counterpart, since the client applies the editor's edits. Phase 4 (2026-09-23) added precise
diagnostic ranges, config reload, and navigation (hover, document links,
definition, references, workspace symbols); phase 5 (2026-09-23) added
code actions, commands, and inlay hints -- every edit they offer is
computed over the byte-range splice machinery, never a re-serialization --
see [Frontmatter splices are a shared engine surface for the CLI's verify
and the language server's
actions](../decisions/frontmatter-edits.md).

## Capabilities

`initialize` advertises `documentLinkProvider: { resolveProvider: false }`,
`definitionProvider: true`, `referencesProvider: true`,
`hoverProvider: true`, `workspaceSymbolProvider: true`,
`codeActionProvider: { codeActionKinds: OKFIT_CODE_ACTION_KINDS }`,
`executeCommandProvider: { commands: OKFIT_COMMANDS }`, and
`inlayHintProvider: true`, alongside the diagnostics push the server has
offered since phase 3. `features/names.ts`'s `OKFIT_COMMANDS`
(`okfit.lsp.setStatus`, `okfit.lsp.markVerified`,
`okfit.lsp.verifyAndMarkStable`, `okfit.lsp.revalidate`, `okfit.lsp.refresh`, `okfit.lsp.applyMigrationFix`, `okfit.lsp.applyMigrationFixes`)
and `OKFIT_CODE_ACTION_KINDS` (`quickfix`, `source.fixAll.okfit`, `source.okfit.migrate`, `okfit.status`, `okfit.verify`)
are the exact strings both `server.ts` and the VS Code extension agree on,
without either importing the other. The command ids sit under `okfit.lsp.`
because `vscode-languageclient` registers every advertised id as a VS Code
command: an id the extension also contributes (its own `okfit.setStatus`,
`okfit.markVerified`) throws "command already exists" while the client
initializes, and the server never starts.

## The bundle set

The server resolves the project's bundle set (`resolveBundleSet`) per workspace folder
and keeps one handle per present bundle, over a `RootSession`, keyed by bundle root; two folders that resolve
to one root share it. A document belongs to the bundle whose root contains its path
(`bundleForPath`); a path in no bundle gets no answer, and a command on it fails with a
typed refusal. The set is resolved on open, save, watched changes, full revalidates and
commands; an edit revalidate reuses the last reference context. Each bundle is validated
by its own config with its named-reference lints; the findings of the set itself are
published on the file they name (`features/setReport.ts`); a refused checkout is one
`bundle-config-invalid` error on its bundle's root `index.md`. A read-only bundle is
offered no code action and its commands are refused (`features/refusals.ts`). Text from a
bundle that is not the project's own is one plain line, and hover and symbols escape
Markdown (`convert/markdown.ts`). Hover and definition follow a reference into another
bundle. See [the decision](../decisions/lsp-one-bundle-per-document.md).

## Config edits

The engine accepts a config file whole or rejects it whole. A config edit that
does not load (a TOML syntax error, a value the schema refuses, or text whose
bundle set cannot exist) is a rejection on the record, and the last good config
keeps serving every document; nothing is cleared. The rejection is one
diagnostic on the config file, `config-invalid` for the project's and local
files and `bundle-config-invalid` for a mounted bundle's own, and it clears when
the file is fixed. It sits on the file's own path when that is under the
workspace folder and otherwise on the consumer's config, at the file start. A
project or local file that never had a good value (a new local file that does not
parse) shows the same diagnostic while its folder is resolved and keeps its set. A
folder with no earlier good config is `Failed` instead: one `config-invalid` on
its config file, at the file start when the failure is a set that cannot exist
(a nested bundle, a name clash), and no bundle served. When a config
file cannot be read, the diagnostic is on that file. A failure to build the set is
on the project's config whatever it could not read (a directory, or the config of a
bundle that may sit outside the folder), and with no project config it is only
logged. The message of a failed read names the path and says which phase failed
(reading the project config, reading the local file, building the set). `okfit/bundleChanged`
reports `revalidated` for a config change, and `dropped` only when a root stops
being served. A known limit: when two workspace folders share one config file
and an edit is usable by one folder and not the other, the folder that can use
the new text serves from it while the file is still recorded as rejected. A
mounted bundle's rejected config is shown at the severity the project's `[lint]`
table sets for `bundle_config_invalid`, and not at all when that is `"off"`. When
several workspace folders mount the bundle, the most severe of their settings
counts, so one project never hides a finding another asked to see. It follows a
change of a folder's config. The CLI and the MCP server fail on the same edit instead, because a run has no last
good config to fall back on. See [The language server keeps serving from the
last good config](../decisions/lsp-keeps-last-good-config.md).

The files a folder's resolution reads can sit on a disk that does not answer. One folder operation waits ten seconds for them in all (`CONFIG_READ_LIMIT`), however many folders it resolves, then goes on without the folders that were not read. A folder with a last good config keeps it, one with none is `Failed`, and the user gets one `window/showMessage` warning per folder. When the late read ends the server resolves the folders it could not read again by itself, at most three times in a row for each, validates the bundles of those it can read and places the open documents (`feature.onReadAgain`, `registry.refreshStalled`); an open, a save or a watched change tries again too and starts the count again (`registry.allowRetries`). At most three late reads are under way at once, and at three no folder is read until one of them ends. [The Decision](../decisions/lsp-keeps-last-good-config.md) has what that costs.

A folder operation numbers its answers, and the registry never replaces an answer with an older one. A folder that is removed and added again while it is resolved is resolved for its new place. The registry also counts the events (an open, a save, a watched change, a change of the folder set, the `okfit.lsp.revalidate` and `okfit.lsp.refresh` commands) and notes how many there had been when each answer was asked for. The first full revalidate that needs a folder resolves it again only when its last answer is from before the latest event, and the others share that answer (`registry.refreshRoot`), so one event resolves each folder once and no revalidate validates against a config older than its event.

The session registry is several files over one state (`session/registryState.ts`). `session/folders.ts` holds what each folder resolves to, `session/roots.ts` the handle of each served root, and `session/configEvents.ts` what a changed config file does. `session/registry.ts` puts them together. Folders that share a root and that one event resolved move it together, so the event installs and announces one handle for it. The window drops a folder only after it has asked the registry, in the same turn, that it is still gone.

## Plugin files

The module of a plugin, and one of the project's own Markdown rules, is a config source: the engine records its real path per folder. When the client declares `workspace.didChangeWatchedFiles.dynamicRegistration` and `relativePatternSupport`, the server registers one `workspace/didChangeWatchedFiles` registration (id `okfit-module-files`, `features/moduleWatchers.ts`). Its patterns are relative to each file's own directory and name the engine's resolved real paths, never text from a plugin. It is made after `initialized`, moved when the set of files moves, and capped at 256 modules (`MAX_WATCHED_MODULES`). A path whose name holds a glob character is not watched. A client that refuses the registration is asked once. The server reads and watches no module the engine did not confine.

The user and system config files (`machineConfigPaths`) are watched besides, outside the cap, so a `load_plugins = false` written in one of them counts without a restart. So are the directories of the set's mounts, at most 256 of them by a bound of their own (`MAX_WATCHED_MOUNTS`, below). An event is known by the path the file was named with and by the real path of its directory (`session/userFiles.ts`).

A watched change reaches the engine as a `ConfigChanged` for the file, which loads the plugin through the gate the first load went through, with no restart. The change events for these files are gathered until 200 ms pass with none (`session/coalesce.ts`, `makeCoalescer`), or two seconds after the first when they never stop, and read as one. A burst still gathering when the client asks the server to shut down is dropped.

A plugin that no longer loads keeps its last good checks and definitions when the refusal is about its text, and puts `plugin-unloadable` on the config file. A module that does not exist is watched at its path, so it is seen when it is made, and when it is deleted and made again. The same holds for a module of Markdown rules.

For a package that is not installed, or that is installed at another version than the declared one, the server watches a `package.json` in `node_modules`. When the config gives a `version` it also watches the package's place in okfit's cache, so `okfit plugins install` takes effect with no restart. Two limits follow. A package that is not installed is watched at `<project>/node_modules/<name>/package.json`, so one that arrives in a directory above is not seen. A wrong version is watched at the real path of the installed `package.json`, so in `node_modules` the right one is seen only when the package manager rewrites that file in place.

A file that the module imports is not watched ([plugin loading limits](../limitations/plugin-loading-limits.md)). Without client support no module is watched, and a plugin is read again when the config file changes.

A client that sends `initializationOptions.workspaceTrusted` that is anything but `true` (VS Code's restricted mode sends `false`; an absent key is trusted) runs no declared plugin and no rule module, and a finding says so.

## Code actions, commands, and inlay hints

`registerCodeActions` (`src/features/actions.ts`) answers
`textDocument/codeAction` for a concept in its session's last-loaded
snapshot. On a `status-missing` diagnostic it offers `Set status: draft`
(preferred) and `Set status: stable` as `quickfix` actions. When the request
range touches the frontmatter block, or `context.only` names the kind, it
also offers one `Set status: <status>` action (kind `okfit.status`) per
status the concept does not already have -- all three when there
is no explicit status or the status is outside the vocabulary (choosing one
fixes it) -- and one `Mark verified by <actor>` action (kind
`okfit.verify`) when a human actor resolves and the concept is neither a
draft, deprecated, of unknown status, nor already verified by that actor,
and `now` is not before its `generated.at`: an action that would write a
verification before the last change is omitted (OKF v0.3 §5.3;
`EditTarget.generated`, `EditFailure` `NotCurrent`, whose message says to run `okfit sync` when the stamp is more than five minutes ahead and to check the clock when it is closer).
On a draft the
same kind instead offers `Mark verified by <actor> and set status: stable`
(#215), one edit equal to what `okfit verify --stable` writes, when that
actor has not yet verified it; the actor is cached per session
handle. On a `verified-drift` diagnostic it offers a preferred `Re-verify as
<actor>` quick fix. The already-verified check uses the engine's
`Trust.evaluate` (given the concept's `generated`, so a binding older than the
last change is not already verified), and the Re-verify quick fix needs the `verified-drift` diagnostic, so with that lint off only `Mark verified` is offered.
A `resource-changed` diagnostic offers the same quick fix. For a concept that cites something, a verify action carries a command
and no edit: the cited files are read when it is chosen, not at each cursor move. A message then names the files that were not recorded.
On a lint diagnostic of any Markdown file it offers `Suppress <code> on this line` and `Suppress <code> in this file`,
which write an `okfit-disable-next-line` or an `okfit-disable-file` comment
([Suppressions](../decisions/suppressions.md)). `features/suppressEdits.ts` tries each edit over the text and offers it only
when the file then holds the comment and every block of it is as it was, so a line in a code block or a table gets the
second action alone; so does a range in the frontmatter, a finding that names no place, and every finding of an `index.md`
or a `log.md`. Both are disabled in a read-only bundle.

On each diagnostic whose finding [carries a fix](../decisions/fixes-on-diagnostics.md) it offers that fix under its own title, in any
Markdown file of a bundle (`features/fixActions.ts`). A safe one is preferred. A suggestion is not: `Insert section "<Name>"`, on
a `shape-section-missing`, adds an empty section where the type's
[shape](../interfaces/okfit-config-schema.md#typesnameshape) orders it, and `shape-section-content` reports it until the author
writes it. The fixes are the engine's `fixesIn` over the current buffer, matched to the diagnostics the client sent by code and
message, and by where they start when several are alike. So a finding the buffer no longer has gets no action, and neither does
one that moved and cannot be told from another. When `context.only` names it, `source.fixAll.okfit` applies every safe fix of the
document in one edit. In a read-only bundle each is disabled with the reason, as the migration quick fixes are.
A client that sent `textDocument.codeAction.disabledSupport: true` in
`initialize` gets, in place of the omitted action, a disabled one for exactly
two failures: an unknown status, and a `generated.at` the entry would not
count against (`NotCurrent`). It has the same title and kind, no `edit` and no
`command`, and `disabled.reason` is `describeFailure`'s text for that failure
(on a draft it is the combined `Mark verified by <actor> and set status:
stable` action). Every other failure still omits the action, and a client
without `disabledSupport` gets the set above unchanged. The server only sends
the disabled action; what a client then shows for it is the client's choice
(`CodeActionOptions`; `serve` reads the capability once, in `onInitialize`). The buffer's `verified` is decoded through core's
`Verification.List`, which accepts a bare mapping. A buffer that starts with a
BOM decodes as a concept (the engine's overlay reads it as its file on disk
would); the server maps every range it sends, and every position it receives,
by one character on line 0 (`convert/bom.ts`), and no edit covers the BOM (#532); a location into a closed on-disk BOM file is in BOM-less coordinates, as VS Code strips the BOM. `registerCommands` (`src/features/commands.ts`) answers
`workspace/executeCommand` for the seven `OKFIT_COMMANDS`:
`okfit.lsp.setStatus [uri, status]`, `okfit.lsp.markVerified [uri]` and
`okfit.lsp.verifyAndMarkStable [uri]` compute a `TextEdit` and send it to
the client with `workspace/applyEdit`, answering the client's own result
verbatim (`verifyAndMarkStable` fails `NotADraft` on a concept whose derived
status is not `draft`, plus `AlreadyVerified`, `ActorUnresolved` and
`Unsupported` like Mark verified; `markVerified` and `verifyAndMarkStable`
both fail `UnknownStatusCannotBeVerified` on a concept whose status is outside
the vocabulary, and the editor has no exception like the CLI's `--stable`); `okfit.lsp.revalidate
[rootUri?]` schedules a `full` revalidate on one named bundle root or every
live session and answers the root URIs revalidated; `okfit.lsp.refresh [rootUri?]` is the same with a refresh request: the root's `full` revalidate is dispatched with `refresh: true`, so every opaque check and every check that requires git or disk (the provenance git tier and the resource, surface and reference checks; the window disables `untracked`) runs again, and the git and disk answers kept for the root are asked afresh, for that revalidate only. `okfit.lsp.applyMigrationFix
[uri, kind]` is the command behind the migration quick fixes: it revalidates
and settles, plans one fix kind for that one file over the open buffers
(`RootSession.planMigration`, one at a time per server), refuses with the engine's reason, worded without the CLI's flags (`migrationRefusalText`), rather than
apply (a link out of the bundle, a file changed since load, the version fix
while a root-only reference remains, a bundle already at 0.3), refuses a buffer
whose version moved meanwhile, and sends one versioned `workspace/applyEdit`
built with the kit's `LspEdit`: one minimal replacement that never covers or doubles a BOM, and an empty edit list when the two texts are identical. The command re-reads the file through `AtomicFile.readText` confined to the bundle root, and a refused read has three texts (a link that stays inside the bundle, a link out, and a file that changed since). It is a command
because a code action's edit carries no version on the client side; the quick fix
carries the command and no edit, one per fix kind, in any bundle file, and a
concept whose integrity is current gets "(then re-verify)" in the title. The
server still writes nothing: the client applies the edit, so only the plan-time
guards run (the engine's write-time recheck does not): an open buffer is protected
by the versioned edit, an unopened file by a re-read after planning that refuses
a file changed on disk, and the version fix is refused at plan time until every
path fix has landed.

`okfit.lsp.applyMigrationFixes [uri]` does the same for every safe fix of the bundle that `uri` is in, as one `workspace/applyEdit` with one entry per file and the version declaration last. It is the command of the source action `Apply every safe OKF 0.3 fix in this bundle` (kind `source.okfit.migrate`), offered in any Markdown file of a bundle that reads as older than 0.3, only when the request names its kind or `source`, so never by a fix-all on save. It has the guards of `okfit validate --target 0.3 --fix`: the plan is made from a bundle loaded over the open buffers; a read-only bundle, or a planned file in a read-only bundle inside this one, stops the run before anything is sent; a file that is a link, links out, or whose buffer or disk text is no longer what the plan read is omitted; and the version is not declared unless every path fix is in the edit. What was omitted, and how many concepts a human must verify again, is told with `window/showMessage`, since the command answers the client's own result.

Both features share
`features/edits.ts`: `editTarget` reads the document's current text and
version from the diagnostics feature's open-document memory (else the file
as loaded, version `null`), `statusTextEdits`/`verifiedTextEdits`/`verifiedStableTextEdits` wrap
[Engine](engine.md)'s `FrontmatterEdits.status`/`.verified`/
`.verifiedWithStatus` over that text (each `verified` edit also binds
`x-okfit-integrity.verified`, with the content digest computed through `Digest`),
and `versionedEdit` sends the result as `documentChanges` carrying the
version. The key's prefix is explained in [okfit's keys carry the x-okfit- prefix](../decisions/okfit-keys-carry-x-okfit-prefix.md). A command's edit goes over `workspace/applyEdit`, so a client
whose buffer has moved on refuses a stale one; a code action's edit carries
no version on the client side (`vscode-languageclient` and VS Code both
drop it), so it stays safe only because it is computed from the current
buffer at request time. `registerInlayHints` (`src/features/inlayHints.ts`)
answers `textDocument/inlayHint` with up to two hints per concept, computed
by the pure `hintsFor(concept, now)`: a trust/staleness hint (`unverified`,
`machine-confirmed`, or `human-reviewed by <by>` for the newest current human
entry, `· stale` appended when stale, `· drifted` when drifted) anchored
after the `status:` value when present, else after `type:` (a `status`
outside the vocabulary anchors on `status` and its label opens `not a
recognised status ·`; `null`, `""`, `[]` (an empty list) or absent stays on
`type:`); and, only when `generated.at` is set, an age hint (`today`,
`1 day ago`, `N days ago`) after its value. All three features answer
`[]`/fail closed the same way navigation does: a missing session, an
unloaded bundle, a non-`file:` URI, or a path outside every bundle root,
never a hang.

## Navigation

Every navigation handler answers from the folder's last revalidated
snapshot (`session.bundle()`/`session.graph()`); none of them trigger a
revalidate or wait on the scheduler, and before a folder's first
revalidate completes they answer `null`/`[]` rather than hang.

- `textDocument/documentLink` returns one link per edge in the open
  file: a concept or file target resolves to that target's absolute path
  as a URI, a raw URL stays a link to itself, and a `missing` target is
  omitted.
- `textDocument/definition` resolves the edge at the request position to
  its target concept's definition location — the H1 heading's range when
  it has one, else the frontmatter block, else `0:0` — and `null` off an
  edge.
- `textDocument/references` returns one `Location` per edge that points
  at the concept under the cursor (self-loop edges excluded), plus the
  definition location itself when `context.includeDeclaration` is set.
- `textDocument/hover` returns `null` off any recognized position, and
  otherwise a markdown `MarkupContent`: on a link or path-field edge, the
  target's title, type, status, trust tier and staleness (tier and
  staleness computed from `Derive`, given `now`), and an integrity line
  (current, drifted with its reason, or none); on the `type:` value,
  that type's description and guidance from the config vocabulary; on a
  top-level frontmatter field key, that field's description.
- `workspace/symbol` returns one `SymbolInformation` per concept across
  every live session, merged, filtered by a case-insensitive substring
  match over id and title (an empty query returns all), capped at 200
  results and sorted by id.

## Custom methods

`registerConcepts` (`src/features/concepts.ts`) wires `okfit/concepts` onto
the transport, and `notifyBundleChanged` sends `okfit/bundleChanged` --
okfit's own protocol extensions for an editor's concept explorer, named
with the `okfit/` prefix since the LSP specification reserves `$/` for its
own extensions and leaves vendor prefixes to implementations. The
[VS Code Extension](vscode-extension.md)'s OKF Concepts tree view and
Language Status item are the first consumer.
`INITIALIZE_RESULT.capabilities.experimental` advertises `{ okfitConcepts:
true, okfitBundles: true }`: the first for this pair, the second for
`okfit/bundles` below, so a client can feature-detect before calling either.
`okfit/concepts` warms up every current workspace folder that has never
been resolved, and runs a first `full` revalidate for any bundle root that
has never loaded -- **at most once per bundle root per session**: the root
is recorded as warmed before the revalidate is scheduled, so a root whose
bundle still fails to load after that attempt is not re-scheduled by a
later request. Only a change gives a root another attempt -- `server.ts`
wires `registerConcepts`'s `forgetWarmup` into the session registry's
`onDispose` (a root stops being served), `onEntryChanged` (a resolution
changed the root's entry, or a folder that serves it could be read again after
its config stalled) and `onConfigAccepted` (a config file of the root's
folder was accepted) callbacks, so a fixed config or a re-added folder is
retried on its next warm-up. It then answers from every live
session's last-loaded bundle. Each bundle carries its `root`, `rootUri` and
`profile`, its `name` in the set (as one plain line), `own` (`true` only for the
project's own bundle) and `access` (`read` when any workspace folder resolves
it into a read checkout, else `read-write`), so a client labels a bundle
without guessing from its directory. Each concept carries its `tier`,
`integrity` and `stale` alongside the derived `status` (`draft`, `stable`,
`deprecated` or `unknown`) and, for an unknown status only, `rawStatus`, the
value as written; `okfit/bundleChanged` is sent from the
registry's own revalidate and dispose callbacks, after diagnostics for the
same change have already published, so a client that re-fetches
`okfit/concepts` on this notification never races the diagnostics it would
otherwise cross-reference.

`okfit/bundles` (`src/features/bundles.ts#registerBundles`) answers every bundle
the workspace folders' sets declare, present or not, where `okfit/concepts`
answers loaded bundles only. A row has the `root`, `rootUri`, `name`, `path`,
`own`, `access`, `state` (`present`, `not-mounted` or `invalid`), `purpose`,
`description` and `concepts` the engine's `bundleRows` gives, the helper MCP's
`list_bundles` answers from too. It adds `readOnlyReason`, why the server refuses
an edit, for a `read` bundle, and `mount`, the checkout to pass to
`okfit bundles mount`, for a not-mounted bundle whose checkout okfit manages and
is missing. A not-mounted row's `reason` says why. A row's `secrets` is a line saying why the bundle was not checked for secrets, absent when it was; the server also logs
it as a warning, once per change. A bundle that is not mounted, invalid or cannot be loaded is a row
with `concepts: null`, never an error. Every request resolves each folder's set
afresh and warms nothing up. Rows are in declaration order, and a root two
folders declare is one row with the narrowest access. Names and prose come from other repositories,
so each is one plain line; a client shows them as text, never as markdown.

`okfit/bundleChanged` has three reasons. `revalidated` and `dropped` name a bundle root. `set` names the workspace folder: its resolved set gained or lost a bundle, or a bundle mounted into it became present, not mounted or invalid. It is sent once per change, since the registry (`session/folders.ts`, `onSetChanged`) compares each resolution with the folder's last one and stores it in one step. A folder's first resolution is not a change, and the project's own bundle is served whatever its state, so its coming and going shows as `revalidated` and `dropped`. The server resolves a folder again when a watched path is at, under or above a declared checkout or bundle whose presence on disk no longer matches the last resolution (`registry.moved`). An editor reports a directory removed as a whole as one event that no `**/*.md` pattern matches, so the server also asks a client that supports dynamic registration to watch each of those directories, and every directory above one inside its project (`registry.mountPaths`), in the registration that holds the plugin files. The in-flight record of each checkout okfit submits from is watched too, there or not, and a change to it resolves the folder again. At most 256 are watched. What a project's own config names comes first, for every workspace folder; what the checkouts hold follows, one directory of each checkout in turn, because another repository can decide how many bundles a checkout has and must not crowd out the rest. A directory past the bound is still right in every answer, only later: when one goes as a whole, the next full revalidate, save, or `okfit/bundles` request resolves the folder and sends the `set`.

A bundle root that two workspace folders serve (a project that mounts a repository, beside that repository's checkout as a folder of its own) has one session. One folder decides what it is, by a fixed rule (`session/serving.ts` over the engine's `decidingView`): the first, in workspace folder order, in which a plugin the bundle declares did not load, whatever kept it out, else the first for which the bundle is its own `[bundle]`, else the first that serves it. So a project that says `load_plugins = false` or does not trust the checkout keeps the bundle's plugins from running when the checkout is open as a folder that runs them. The handle takes that folder's entry whole (name, config, profile, plugins, project root), never a part of another's, and never by who resolved first or last. Three answers are for all the folders: `access` is `read` when any of them sees `read`; `own` is true only when each folder's project has it as its own bundle, since where one mounts it its text is another repository's; and the reason it is read-only is that of the deciding folder when it is the one that sees `read`, else of the first that does, whole. The registry installs a new handle and revalidates when another folder decides (whatever it sees, since references resolve against the rest of its set), when the deciding folder's view changes, where its references lead included, or when the access changes: a folder added, removed, starting or stopping to serve the root, or its config edited. A folder serves a live root from the resolution that reaches it, as in the engine. A change in any other folder does nothing, so asking again changes nothing. The engine validates the root by the same rule, given each folder's place in the workspace (`FolderInput.order`). An `okfit/bundles` row follows it too, among the folders that hold the bundle when any does; its `own` is false when any folder mounts it, so a client that hides a project's own missing bundle still shows one that is a missing mount. Only folders the server has resolved count; `okfit/concepts` and `okfit/bundles` resolve every one.

Two of those answers count every folder that declares the root, not only those that serve it. A project that mounts a bundle with `access = "read"` keeps it read-only when the bundle's own config breaks and the mount is `invalid`. A bundle whose own config cannot be read is read-only too, whatever the project says, because that config may say `access = "read"`. The reason then says that the config could not be read. The server refuses every edit command in that bundle until its config loads, also when another folder has it as its own.

A folder whose config stops loading serves nothing, but what its last config that loaded declares still counts. So a broken config never makes a bundle writable through another folder, and never makes another repository's text the user's own. This narrows `access` and `own` and nothing else: it decides no entry, keeps no root alive and changes no finding. It ends when the folder loads again or leaves the workspace. A read-write access that the folder had grants nothing. The refusal, the disabled actions and the `okfit/bundles` row name the folder whose config does not load. A command looks at the access when it starts and again just before it sends its edit.

Two folders can place bundles inside one another, which the engine refuses within one set. A file is read-only when any folder has a bundle read-only that holds it, whichever bundle the command or the action went through. This works both ways. A read-only bundle inside another folder's bundle keeps its own files read-only, and the rest of the outer bundle can be written. A read-only bundle around another folder's bundle keeps that one's files read-only too, as the engine does for a bundle whose own config says `access = "read"`. The session and the `okfit/bundles` row of a bundle say `read` then, with the reason that a command gives. The outer bundle stays `read-write` when only a bundle inside it is read-only. The folder counts by its last config that loaded. A link to a read-only file is read-only too, since an editor writes through it. `applyMigrationFixes` stops when one file it would change is read-only.

For the access and `own`, two spellings of one directory are one bundle: a mount that says `../A` for the folder `a`, on a disk that finds a name in any letter case. The server asks the disk for the device and inode of each root, and never folds the case itself, so `A` and `a` stay two bundles on a disk that keeps them apart. It asks again each time a folder resolves. Each spelling still has its own session and its own `okfit/bundles` row, since the engine keys a bundle by the path of its root.

There are three known limits. The server knows only what it has seen load: a folder whose config has not loaded since it was added declares nothing, so another folder can write a bundle that it mounts read-only. The same holds after a restart of the server. A code action goes by where the roots were when their folders last resolved, while a command resolves them first. A second hard link to a file of a read-only bundle is not seen as that file.

## The transport seam

Features never import `vscode-languageserver` directly; they code against
`LspTransportShape` (`src/protocol/LspTransport.ts`), which has eight
members: `onInitialize`, `onInitialized`, `onShutdown` (the lifecycle
hooks), `onRequest`, `onNotification` (handler registration, order
independent), `sendNotification`, `sendRequest`, and `listen` (starts
reading and resolves once with a `ListenOutcome` when the connection
ends). `ListenOutcome.reason` is `"exit"` or `"closed"`, and
`shutdownReceived` says whether `shutdown` arrived first; the transport
never exits the process itself, so `main.ts` alone maps the outcome to an
exit code. `src/protocol/reference.ts#makeReferenceTransport` is the only
implementation today, built on the reference `vscode-languageserver`
library with its own watchdog so the library's own `process.exit`-on-exit
behavior never fires; a future transport is done when
`__test__/protocol/reference.test.ts` passes unchanged against it — see
[The language server runs the reference vscode-languageserver library
behind an Effect transport
seam](../decisions/lsp-reference-transport.md).

## Publishing rules

- `didOpen`/`didSave` schedule the `full` revalidate tier; `didChange`/
  `didClose` schedule `edit`. The scheduler's debounce carries a
  `maxWait` ceiling (default 1 s, measured from the first `schedule` of
  an idle scheduler), so a steady stream of edits still publishes rather
  than debouncing forever.
- The registry holds one handle per resolved bundle root, shared and
  reference-counted across every workspace folder that resolves to it:
  two folders resolving to the same `okf/` share one handle rather than
  each building its own. It is bookkeeping over the window's engine
  (`session/window.ts`), one `Engine` over every workspace folder that holds
  the open buffers, the config files and each bundle's results. The server
  registers no file watchers. When a client sends
  `workspace/didChangeWatchedFiles`, a change schedules `full` on every live
  session. A config discovery file (a project config name or its
  `.local.toml` sibling, matched by base name, so a change to the local
  override counts too) goes to the window as one config event, once however
  many folders share it, and every resolved folder is brought in line with what
  it resolves to now. A config that loads and changes a bundle's entry installs
  a fresh handle for that root around the same scheduler and schedules a full
  revalidate: nothing is disposed, open buffers stay in the engine, and the
  diagnostics that differ under the new config reach the client through the next
  revalidate's `changed` map. A config that does not load changes none of that;
  see [Config edits](#config-edits). A root stops being served when its last
  folder is removed (`workspace/didChangeWorkspaceFolders` removing a folder
  that shares a root with another live folder clears nothing), when the folder's
  set no longer holds it, or when the folder cannot be resolved at all; its
  `onDispose` then runs once and every URI the root last published non-empty
  receives `[]` exactly once.
- A config that describes a bundle set with no `[bundle]` table is served like any other: one handle per present bundle, a document answered by the bundle its path is in ([The language server serves every present bundle](../decisions/lsp-one-bundle-per-document.md)). A folder whose
  config has never loaded logs one warning per distinct error, shows it as one
  `config-invalid` on its config file, serves no bundle, and is resolved again
  on `didOpen`, `didSave`, a command and any watched-file change under it, so
  fixing the config and saving recovers it. A folder that has resolved before
  keeps serving from its last good config.
- `--clientProcessId` is accepted, and the server still exits on `exit`.
  The transport's own liveness signal is the input stream closing; the
  reference library's node entry separately polls that process and
  exits with code 1 if it disappears first.
- One `textDocument/publishDiagnostics` per document URI that has a key in the
  engine's `changed` map, and nothing else: an unchanged URI is not republished, an
  emptied one publishes `[]`, and a file that is not open in the editor
  still publishes. The list sent is that URI's whole current set, read from
  the `Validated` outcome's `current`.
- A bundle-level diagnostic (engine file `""`) publishes against the
  bundle root's `index.md`, together with that file's own diagnostics in one
  notification: either changing resends both.
- The window's engine is built with `disabledChecks` holding `untracked`,
  `config-local-tracked` and `private-concept-named`, the three checks that ask git, so a keystroke or a save
  never spawns git for them. `checkout-unsettled` stays on: a folder's resolution reads it from files, and the set
  report publishes it on the config file, so a keystroke never reads a record; the rest of the checks run, and the ones that
  require git or disk run on a `full` revalidate only.
- The OKF 0.3 migration report is part of the diagnostics. The window's
  engine is built with `migrationTarget: OKF_SPEC_VERSION`, and decides on each
  revalidate: a bundle that reads as older than 0.3 carries `migrate` diagnostics (at least one version
  finding: `okf-version-older`, or `okf-version-undeclared` when none is
  declared), a current one carries none. There is no toggle and no source action. An edit to the open
  `index.md`'s `okf_version` clears or restores the report from every file on
  the next revalidate. A fixable finding's diagnostic carries `data: { source:
  "migrate", fix }` with the fix kind, for a client to act on; a finding with
  nothing to fix (an undeclared bundle with no root index, say) carries no `fix`.
  An existing v0.2 or undeclared bundle therefore shows warnings as soon as
  it is opened (a version finding plus one per root-only link), and VS Code's
  language status item turns to a warning for it until it declares
  `okf_version: "0.3"`.
- A revalidate that fails logs one warning naming the bundle root and
  publishes nothing.
- An open document of [the repository scope](../decisions/repository-scope.md) publishes the `markdown/*` and `hard-wrapped-paragraph` findings of its buffer
  (`session/repository.ts`) and `[]` when it is closed or leaves the scope; it has the fix and suppress actions too. The scope is asked for on open,
  on save, on a watched change and when a folder resolves, never on a keystroke. Every workspace folder over the path is asked, the nearest first. A change of a folder or its set places the open documents again, and a buffer past `isRepositoryFileTooLarge` gets nothing.
- A non-`file:` URI, and any other document outside every discovered bundle
  root, is ignored; a folder added later serves the next event for it.
- Notification work runs on one queue drained by a single fiber, in arrival order, so a `didChange` can never overtake an earlier `didOpen`; `shutdown` drains that queue up to its own arrival, then waits for every scheduler to settle, so everything sent before it is published before the response. It waits ten seconds at most, then answers. Closing the server ends a folder resolution that is waiting for its files, or for its turn behind another, at once, with nothing applied; the refresh of a full revalidate belongs to the server's scope, so none outlives the server.

## Crash policy

`main.ts` runs under `ProcessGuard.run` from `@effected/kit/guard` with the
`exitBeforeConnect` policy, the same as the MCP server: a stray error before
the transport is up exits `1`; once serving it is logged to stderr and the
server keeps answering, since every answer is derived from the bundle on disk
and Claude Code does not reliably respawn a language server that exits. Every
launch failure, a missing `HOME` included, is reported on stderr by
`LspStdio.launch` (`@effected/lsp`): stdout is the JSON-RPC wire and carries
nothing but frames. `LspStdio.teardown(process)` maps the session end to the
exit code (`1` only for `exit` without `shutdown`) and always ends the
process, since a clean `shutdown` + `exit` otherwise waits on a stdin the
client never closes first. The e2e suite drives the bin through the kit's
`LspProcess`.
Rationale and the accepted stale-state caveat: [the crash-policy Decision](../decisions/server-crash-survival.md).

## Boundaries

No file under `src/` reads `process` except `bin.ts`, `main.ts`, and
`version.ts`'s build-time constant; no file under `src/` writes to
stdout — the transport is the only writer, and only through the stream
`main.ts` hands it; only `src/protocol/reference.ts`, `src/main.ts`, and
the type-only `src/protocol/types.ts` may import from
`vscode-languageserver*`. `__test__/boundaries.test.ts` enforces all
three in one `@effected/workspaces/testing` `SourceBoundary.scan` call,
using `allowRules` to waive one named rule per file (so `main.ts` is
exempt from the `process` rule but still checked for a stray stdout
write) rather than exempting a file from every rule at once -- see
[okfit's front ends build on @effected/{engine,cli,mcp} rather than
hand-rolled equivalents](../decisions/effected-kit-adoption.md).

The concepts wire (`features/concepts.ts`) sends the derived status, so a concept whose `status` is outside `draft`, `stable` and `deprecated` arrives as `unknown` with its `rawStatus`, and an unknown status is nowhere read as `stable`. `features/edits.ts` holds raw YAML rather than a `Concept`, so `derivedStatusOf` maps a raw `status` to a derived status for it, using core's `Concept.isAbsent` for the absent test; a test runs it against `Derive.status` over one table of values so they cannot drift. A `superseded_by` value is a path field in core, so document links and definition on it come from the shared graph with no server change. The session registry passes the resolved `projectRoot` to the engine, so a `resource` that points outside the project is reported as `resource-outside-project` and never read.

## Links

- [Engine](engine.md) — the engine the window runs on, the overlay filesystem
  , and the revalidate this package schedules and calls.
- [Plugin](plugin.md) — the meta-package whose third bin shim launches
  this server.
- [AI Plugins](ai-plugins.md) — registers
  `lspServers.okfit` and loads this server lazily.
- [VS Code Extension](vscode-extension.md) — the language client and
  concept explorer built on this server, including `okfit/concepts` and
  `okfit/bundleChanged`.
- [The language server runs the reference vscode-languageserver library
  behind an Effect transport
  seam](../decisions/lsp-reference-transport.md)
- [Two narrow interrupt windows in the LSP session registry are
  documented, not
  closed](../limitations/lsp-registry-interrupt-windows.md) — the
  swap-then-dispose gap of a released root and a build's make-then-install
  gap, both accepted rather than fixed.
- Telemetry: the `okfit-lsp` bin's OTLP export follows [Telemetry export at the three entry points](../interfaces/telemetry.md). Every request, and every notification but `textDocument/didChange`, runs under one kit span naming its method (`protocol/messageSpans.ts` for requests, `serve` for the queued notification units); a debounced revalidate is a root, never a child of a message.
