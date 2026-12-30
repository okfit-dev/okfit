# @okfit/lsp

Language Server Protocol server for [okfit](https://github.com/okfit-dev/okfit). Publishes background diagnostics for an Open Knowledge Format bundle into any LSP client, Claude Code included.

> **Part of the okfit kit.** Most users want **[@okfit/plugin](https://www.npmjs.com/package/@okfit/plugin)**, which pulls this package in automatically and launches this server through the Claude Code plugin's `lspServers.okfit` entry.

## What it is

`@okfit/lsp` speaks the Language Server Protocol over stdio for one or
more discovered OKF bundles. The `.md` binding is the client's own
registration (the Claude Code plugin manifest's `extensionToLanguage`);
this server answers for any document under a discovered bundle root. It
discovers a bundle per workspace folder the same way the CLI and MCP
server do, and
publishes `okfit validate`'s diagnostics as documents open, change, save,
or close. It
writes nothing to the bundle on its own -- every edit it computes (setting a
concept's status, appending a `verified` entry) is sent to the client as a
`workspace/applyEdit` request, never written directly, so the client remains
the one thing that ever touches disk.

## Launching it

Most users never invoke this directly — the Claude Code plugin's
`bin/start-lsp.sh` loader resolves the project's own
`node_modules/.bin/okfit-lsp` and falls back to `npx --yes @okfit/lsp`
when it is not installed. To run it directly, the package's own bin is
`okfit-lsp --stdio`; `--stdio` is accepted and silently ignored, since
streams are always stdin/stdout. `--node-ipc`, `--socket`, and `--pipe`
are not supported. `--clientProcessId=<pid>` is accepted, and the server
still exits on `exit`. The server's own signal that the client has gone
is its input stream closing; the underlying `vscode-languageserver`
library separately polls that process and exits with code 1 if it
disappears first.

## Publishing behaviour

- `didOpen`/`didSave` trigger a full revalidate; `didChange`/`didClose`
  trigger a cheaper edit-tier revalidate.
- The server registers no file watchers. When a client sends
  `workspace/didChangeWatchedFiles` itself, a change triggers a full
  revalidate on every live session. A config discovery file is the
  exception: it drops that folder's session, and nothing is republished
  until the next document event. Claude Code sends no watched-file
  events, so a config edit during a Claude Code session needs a session
  restart to take effect.
- A folder whose config fails to load is logged once and retried on the
  next `didOpen` or `didSave` under it, so fixing the config and saving
  a document recovers it.
- Exactly one `textDocument/publishDiagnostics` per document URI whose
  diagnostic set changed: an unchanged file is not republished, an emptied file
  publishes `[]`, and a file not open in the editor still publishes when
  its diagnostics change.
- A bundle-level diagnostic publishes against the bundle root's
  `index.md`, together with that file's own diagnostics in one notification.
- A non-`file:` URI, and any document outside every discovered bundle
  root, is ignored.
- Diagnostics for several files can arrive together in one client
  notification batch; in Claude Code that batch reaches the model's
  context on the next `Edit` or `Write` tool call, not immediately.

## Custom methods

Two `okfit/`-prefixed extensions, for editor front ends (the VS Code
extension's concept explorer); neither is part of the LSP standard, and the
LSP specification reserves `$/` for its own extensions, leaving vendor
prefixes to implementations.

- **`okfit/concepts`** (request, params `{}`) warms up every workspace folder
  that has never been resolved and runs a first revalidate for any bundle
  that has never loaded -- once per bundle root per session; a root whose
  bundle still fails to load after that first warm-up is not re-scheduled by
  a later request, only by a rebuild (a config fix, or the root's last
  workspace folder going away and a new one arriving) -- then answers with
  every live workspace folder's
  loaded bundle as `{ bundles: [{ root, rootUri, profile, concepts: [{ id,
  uri, title, type, status, tier, integrity, stale }] }] }`: `status` is `"draft" | "stable" |
  "deprecated" | undefined` (absent when the frontmatter has none), `stale`
  is computed against the request time, and a bundle that still failed to
  load (no config, or one that failed) contributes no bundle entry.
- **`okfit/bundleChanged`** (notification, params `{ rootUri, reason:
  "revalidated" | "dropped" | "set" }`) is sent after every revalidate of a bundle
  root's diagnostics, after that root's session is dropped, and once when a
  workspace folder's set gains or loses a bundle or a mounted bundle appears or
  goes (`"set"`, where `rootUri` is the folder), so a client knows when to
  re-fetch `okfit/concepts` and `okfit/bundles`. The server advertises support with
  `experimental: { okfitConcepts: true }` in `initialize`'s result.
- **`okfit/bundles`** (request, params `{}`) answers every bundle the workspace
  declares, present or not: its name, path, ownership, access, state, purpose,
  description and concept count, why it is read-only, and the checkout that
  `okfit bundles mount` would put in place when it is missing. A bundle that is
  not mounted or invalid is a row, never an error. The server advertises support
  with `experimental: { okfitBundles: true }`.

## Commands

`workspace/executeCommand` (the server advertises `executeCommandProvider.commands`
in `initialize`'s result) answers four okfit command ids. Arguments are
`ExecuteCommandParams.arguments`, an array positional by index; a wrong shape
fails naming what was expected. The ids sit under `okfit.lsp.` so they never
collide with a client extension's own command ids: `vscode-languageclient`
registers every advertised id as an editor command, and a duplicate stops the
client from starting.

- **`okfit.lsp.setStatus`** -- args `[uri, status]` (`status` one of `"draft" |
  "stable" | "deprecated"`). Computes the `TextEdit` that sets the concept at
  `uri`'s top-level `status`, sends it to the client with `workspace/applyEdit`,
  and answers the client's own `ApplyWorkspaceEditResult` verbatim.
- **`okfit.lsp.markVerified`** -- args `[uri]`. Computes the `TextEdit` that
  appends a `verified` entry (the resolved git identity, `Derivation.generatedBy`)
  to the concept at `uri`, sends it the same way, and answers the client's
  result. Fails when no actor resolves; the concept is a draft, deprecated or of
  an unknown status; it is already verified by that actor (a binding that is
  current under OKF 0.3 §5.3 and covers the current content); its `generated.at`
  is later than now (the entry would not be current); its content cannot be
  hashed; or its frontmatter shape cannot be edited.
- **`okfit.lsp.verifyAndMarkStable`** -- args `[uri]`. For a draft concept,
  computes the edits that set `status: stable` and append a `verified` entry in
  one write (what `okfit verify --stable` does), and sends them the same way.
  Fails for a concept that is not a draft, one already verified by that actor,
  or when no actor resolves.
- **`okfit.lsp.revalidate`** -- args `[rootUri?]`, or no arguments at all.
  Schedules a full revalidate (republishing diagnostics and sending
  `okfit/bundleChanged`) on the named bundle root, or on every live session
  when the argument is omitted, and answers `{ roots: [rootUri, ...] }` with
  the root URIs it revalidated -- `{ roots: [] }` for a root no live session
  resolves to.
- **`okfit.lsp.refresh`** -- the same arguments and answer as
  `okfit.lsp.revalidate`, and the same full revalidate, with a refresh request:
  every check that reads outside the bundle (git history, for one) runs again,
  whatever its refresh policy says, for that revalidate only.

Both edit commands, and the code actions, compute their edit against the
document's current editor text (or the file on disk when it is not open).
The commands send it as a versioned `documentChanges` entry over
`workspace/applyEdit`, so a client whose buffer has changed since refuses
the edit rather than applying it at stale offsets. A code action's edit is
not versioned on the client side -- `vscode-languageclient` and VS Code
both drop the version when applying a code action -- so it stays safe only
because it is computed from the current buffer at request time, not because
a stale one is refused.

A diagnostic whose finding has a fix carries it as a quick fix, in any Markdown
file of a bundle: most `markdown/<rule>` findings have one, and so may a
profile's. An editor that runs `source.fixAll.okfit` (on save, for example)
applies every safe fix of the document in one edit.

In a bundle that reads as older than OKF 0.3, the source action `Apply every safe OKF 0.3 fix in this bundle` (kind `source.okfit.migrate`, command `okfit.lsp.applyMigrationFixes [uri]`) makes the two fixes of `okfit validate --target 0.3 --fix` over the whole bundle as one edit. It leaves out a file that changed meanwhile or is a link, declares the version only when every other fix is in the edit, and says what it left out.

A `shape-section-missing` diagnostic carries an `Insert section "<Name>"` quick
fix. It adds the empty section where the type's shape orders it, and leaves the
text to you: a section left empty is what `shape-section-content` reports, and
fix-all leaves it out. A section that has no place in the document gets no quick
fix. The default `software-project` profile ships shapes with their lints off, so
under it there is no such diagnostic until the config sets
`shape_section_missing` in `[lint]`.

A lint diagnostic in any Markdown file of a bundle carries `Suppress <code> on
this line` and `Suppress <code> in this file`. Each writes an `okfit-disable`
comment. The first is left out where a comment has no place, such as a code
block, a table, the frontmatter or an `index.md`.

Hover on a concept shows its `integrity` (`current`, `drifted` or `none`),
inlay hints append `· drifted` to a drifted concept's hint, and a
`verified-drift` diagnostic carries a preferred `Re-verify as <actor>` quick
fix. So does a `resource-changed` diagnostic, for a cited file that changed since
a human verified the concept, and the hover then has a `cited code` line. A verify
action on a concept that cites files reads them when it is chosen, and a message
names any file it did not record. `okfit/concepts` entries carry `tier` and `integrity` beside `status`.

## Status

Diagnostics, navigation, hover, code actions and commands, shipped through
phase 5 of the LSP roadmap; see the project's own
[`roadmaps/lsp-server-and-vscode-extension`](https://github.com/okfit-dev/okf/blob/main/bundles/tooling/roadmaps/lsp-server-and-vscode-extension.md) for the full plan.

## License

[MIT](LICENSE)
