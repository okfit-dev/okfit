---
type: Decision
title: The language server keeps serving from the last good config, and the CLI and the MCP server fail on a config that does not load
description: "A config edit that does not load no longer clears the language server's diagnostics: the last good config keeps serving every document and the rejection is one diagnostic on the config file, cleared when the file is fixed. okfit validate and the MCP validate_bundle tool still fail on the same text with the same typed error, because a run has no earlier config to serve from and an agent cannot see a diagnostic on a file."
tags:
  - architecture
  - dx
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
sources:
  - resource: ../../packages/lsp/src/session/window.ts
    title: The window engine, one Engine over every workspace folder, and its rejections.
  - resource: ../../packages/lsp/src/session/registry.ts
    title: The registry, bookkeeping over the window; a handle is replaced in place when its entry changes.
  - resource: ../../packages/lsp/src/features/setReport.ts
    title: Where a rejection is published.
  - resource: ../../packages/engine/src/engine/boundedReads.ts
    title: The bounded wait for a folder's files.
  - resource: ../../packages/engine/src/engine/configFiles.ts
    title: The commit rule, a config file accepted whole or rejected whole.
  - resource: ../../packages/cli/src/commands/validate.ts
    title: validate builds one engine per run.
  - resource: ../../packages/mcp/src/tools/validateBundle.ts
    title: validate_bundle builds one engine per call.
x-okfit-integrity:
  generated:
    body: dcc317020c1a141c
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 2069cbb3ba439803
    resources:
      '../../packages/lsp/src/session/window.ts': f48e833b39ca2930
      '../../packages/lsp/src/session/registry.ts': 13825f003fdf7ee4
      '../../packages/lsp/src/features/setReport.ts': 95ef1300567676fd
      '../../packages/engine/src/engine/boundedReads.ts': 0cb37a048167c622
      '../../packages/engine/src/engine/configFiles.ts': ea3d78ba804d0f33
      '../../packages/cli/src/commands/validate.ts': 5746b05d8c61d839
      '../../packages/mcp/src/tools/validateBundle.ts': d1bd40dc98959360
verified:
  - by: human:spencer
    at: 2026-12-08T19:45:54Z
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-24T16:11:06Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# The language server keeps serving from the last good config, and the CLI and the MCP server fail on a config that does not load

## Context

When a config file changed to text that did not load, the language server disposed the
session of every bundle root that folder served and built a fresh one. The fresh build
failed, so the diagnostics the roots had published were cleared and nothing was served
until the file was fixed. The author saw an editor with no findings at the moment the
config was broken.

`okfit validate`, the MCP `validate_bundle` tool and the language server now run on one
engine ([Engine](../modules/engine.md)). The engine accepts a config file whole or
rejects it whole, and a rejected edit leaves the last good value on record. The three
front ends do not all treat a rejected edit the same way.

## Decision

**The language server keeps serving from the last good config.** One engine serves the
whole window. A config edit that fails to load (a syntax error, a value the schema
refuses, or text whose bundle set cannot exist) is a rejection on the engine's record.
The folder keeps its last good set, every document keeps its diagnostics, and the
rejection is one diagnostic on the config file: `config-invalid` for a project or local
file, `bundle-config-invalid` for a mounted bundle's own config. It sits on the file's
own path when that is under the workspace folder, otherwise on the consumer's config at
the file start, and it clears once when the file is fixed. A project or local file that
never had a good value (a new local file that does not parse) is shown the same way while
every folder that holds it is resolved: the folder keeps its set, and the file carries
the one diagnostic. A root's handle is replaced in
place when its entry changes; `onDispose` runs only when a root stops being served, so a
config edit never publishes `[]` for a root. `okfit/bundleChanged` reports `revalidated`
for a config change and `dropped` only for a root that stops being served.

**A folder that was never good fails.** With no last good config there is nothing to serve from. The folder is `Failed`, serves no bundle and shows one `config-invalid` on its config file, at the file start when the failure is a set that cannot exist, such as a nested bundle or a name clash. When a file's folders disagree (one resolved, one failed), the rejection adds no diagnostic, and the failed folder's own `config-invalid` stands on the file that folder's failure names. A set that cannot exist names the project config file, so a local file that never loaded, and is held by such a folder, carries no diagnostic of its own while the project file carries `config-invalid`. A folder's set report is built when that folder resolves, and built again when another folder that shows the same rejection is added, fails or is removed, so a file never carries a rejection that is no longer in force.

**A config read that does not answer counts the same way.** The files a folder's resolution reads can sit on a disk that does not answer. One folder operation waits ten seconds for them in all (`CONFIG_READ_LIMIT`), however many folders it resolves, then goes on without the folders that were not read. A folder with a last good config keeps it, and one that never had one is `Failed`, which has no file to show a diagnostic on. The user is told once per folder, in a `window/showMessage` warning and one log line, until its files can be read again. A read that ends late changes nothing itself, but when it ends the server resolves the folders it could not read again, in one operation, validates the bundles of those it can read now and gives each open document to the one that serves it. It does this by itself at most three times in a row for a folder whose reads keep running over; then the folder waits for the next user or file event (a document opened or saved, a watched change, a change of the grants). Such an event starts the count again, and so does an answer that arrives in time. A folder that was answered at once, because its earlier read is still under way, has spent none of the three, and a request the client sends by itself, such as `okfit/bundles`, starts no new count. The user is not told again for each try. An event that resolves the folder (a document opened or saved, a watched config change) tries again too; while the earlier read is still under way it is answered at once and starts no second read. There is no timer that tries again. Until the folder can be read, a full revalidate of its bundle does not run and what it published last stands, unless another folder that can be read serves the bundle too.

At most three late reads are under way at once, one fewer than the threads Node reads files with, so documents can still be read. Folders whose project file is the same are held up by one read of it. While three are late no folder is read again: each one an event asks for keeps its last good config, or stays `Failed`, whether or not its own disk answers, until one of the three ends.

Ten seconds is longer than a local disk needs, also one that has to spin up. A cold network mount can take longer and is served when its read ends. An operation behind a stalled one waits up to ten seconds for its turn, and that wait ends at once when the server closes. The limit is the engine's `configReadLimit` option. The CLI and the MCP server do not set it: a run that ends with its one event has nothing else to go on with.

**The CLI and the MCP server fail as before.** `okfit validate` builds one engine per run,
and `validate_bundle` builds one per call. Neither engine has an earlier good state, so a
project or local config file that is rejected fails the run with the same typed error and
the same exit code as before; a mounted bundle's rejected config makes that bundle
`invalid`. Two reasons:

- An agent cannot see a diagnostic on a config file. It reads a tool result. A report
  built from the last good config, with the rejection placed on a file the agent is not
  looking at, reads as a clean run over a config that no longer says what it was run with.
- `validate_bundle` must equal `okfit validate` for the same tree (the MCP suite pins the
  two reports together). A call that served a last good config would answer differently
  from the CLI on the same text.

**One engine per MCP call.** The server builds an engine for each `validate_bundle` call
rather than one for the server, so it holds no last good value. The two resources and
every other tool keep resolving the set and loading the bundle themselves, and stay off
the engine until an engine outlives a call.

## Alternatives rejected

- **Dispose and rebuild** (the earlier behavior). It cleared a root's diagnostics for as
  long as the config was broken, and it carried the open buffers across a swap of the
  session. The swap-then-dispose gap that left is recorded in [Two narrow interrupt
  windows in the LSP session registry](../limitations/lsp-registry-interrupt-windows.md).
- **Serving the last good config to agents.** An engine that outlives a call could hold
  one for the MCP server. It would answer a tool call from a config the file on disk no
  longer holds, and the agent could not tell.

## Consequences

- A folder that uses the last good config is not the same as a healthy one: the
  config file carries an error until it is fixed, and a fix that loads clears it.
- A mounted bundle's own config that is rejected while the consumer's config loads is
  published as `bundle-config-invalid` on that file, and the bundle keeps validating by its
  last good config.
- When two workspace folders share one config file and an edit is usable by one folder and
  not the other, the folder that can use the new text serves from it while the file is
  still recorded as rejected.
- The MCP server holds no last good config. A server-wide engine would give it one, and
  this Decision does not build it.
- A shutdown waits for work under way no longer than those ten seconds, then answers. A read the operating system never ends still holds the exit of the process: Node waits for it in `process.exit`, so a server on a dead mount can outlive its `exit` until the mount answers or the client kills it.
- Folders on separate dead disks that are asked for one after another each cost their own operation ten seconds, until three reads are late.
- A folder whose config always takes longer than ten seconds to read holds the other folder operations for the limit each time it is read: once for the event, and at most three times more until the next one.
- Only the reads of a folder's resolution, and the look at whether a mounted directory came or went, are bounded. A bundle's documents are read without a limit, so a mount that stops answering between the two holds that bundle's revalidate.
- When the project's config or its local override cannot be read at all (for example,
  permission denied), `validate_bundle` refuses with the phase that failed, the file, the
  config hint and `describe_vocabulary` as the suggested tool. A read that fails while the bundle
  set is built is one line with the config hint and no suggested tool, because it can be about a
  checkout's file.
- A malformed TOML config's message now ends with the parser's code and position, in the
  CLI's stderr and JSON error envelope and in the engine's `ConfigMalformedError`.

See [LSP](../modules/lsp.md) for what the server publishes, [MCP](../modules/mcp.md) and
[CLI](../modules/cli.md) for how each runs `validate`, and [The language server serves every
present bundle, one bundle per document, chosen by path](lsp-one-bundle-per-document.md)
for the set the window resolves.
