---
type: Decision
title: The language server serves every present bundle, one bundle per document, chosen by path
description: "okfit-lsp holds one handle per present bundle of the set and answers a document from the bundle whose root contains its path; the set is resolved on open, save, watched changes, full revalidates and commands, edit revalidates reuse the last reference context, access is enforced by withholding actions and re-checking commands, mounted text is cleaned to a plain line, and a refused checkout is an error finding on its bundle."
tags:
  - architecture
  - security
status: stable
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
sources:
  - resource: ../../packages/lsp/src/session/registry.ts
    title: The registry of sessions keyed by bundle root, the set resolution and the access it holds.
  - resource: ../../packages/engine/src/config/choose.ts
    title: bundleForPath, the one choice of bundle by a document's path.
  - resource: ../../packages/lsp/src/features/refusals.ts
    title: The refusals a command answers for a file no bundle can take an edit into.
  - resource: ../../packages/lsp/src/features/diagnostics.ts
    title: The publisher, the set report and the refused-checkout finding.
x-okfit-integrity:
  generated:
    body: bb86f5c40f82cb8d
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 33d0c6737c9a77e7
    resources:
      '../../packages/lsp/src/session/registry.ts': 13825f003fdf7ee4
      '../../packages/engine/src/config/choose.ts': b7800198d7815f46
      '../../packages/lsp/src/features/refusals.ts': 7f98e18ac0ab959e
      '../../packages/lsp/src/features/diagnostics.ts': 4a93b3a08d6f4aee
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-24T02:21:58Z
  - by: human:spencer
    at: 2026-12-27T04:03:24Z
  - by: human:spencer
    at: 2026-12-27T12:59:52Z
  - by: human:spencer
    at: 2026-12-28T17:46:53Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# The language server serves every present bundle, one bundle per document, chosen by path

## Context

`okfit-lsp` served only the project's own bundle: a mounted bundle got no editor
diagnostics, and a config that describes a set with no bundle of its own got no session
at all.
The MCP server already serves the set one bundle per call ([The MCP server serves the
bundle set one bundle per call](mcp-one-bundle-per-call.md)). This is the second piece
of slice 4 of [the multi-bundle roadmap](../roadmaps/multi-bundle-sets.md).

## Decision

**One bundle per document, chosen by the document's path.** The server keeps one
handle per present bundle of the set, keyed by bundle root, and a document belongs to
the bundle whose root contains it (the engine's `bundleForPath`; the set refuses nested
bundles, so at most one root does). A path in no bundle is answered as outside, never
guessed. The folders over the path are asked first, then the others, because a checkout can lie outside every workspace folder; a Markdown file of [the repository scope](repository-scope.md) gets the Markdown rules' findings and fixes and nothing else. Concept ids stay bundle-relative, so there are no qualified ids.

**The set is resolved at the moments it can have changed.** On open, save, a watched
file change, a full revalidate and a command the folder's set is resolved again; a root
whose entry changed gets a fresh handle and a full revalidate, and a root the set no
longer serves is released. One event resolves a folder once, however many of its bundles are validated for it, and a full revalidate never answers from a resolution that was asked for before the event. An edit revalidate (every keystroke) does not
resolve: it reuses the reference context the last full revalidate built, so typing never
reloads the set.

**Parity is the CLI minus the git-backed list.** Each served bundle gets its own config's
lints, its named-reference lints (a reference into another bundle resolves against the
other bundle's concepts) and its own migration report; hover and definition follow a
reference into another bundle. The `untracked` tier that asks git which files are
tracked stays with the CLI.

**Set findings go on the file they name.** The findings of the set itself (a bundle whose
`okfit.toml` does not parse, a tracked local config) are published on that file, or on
the consumer's config when no file is named, and cleared when the set no longer has them.
A config that cannot be resolved is one `config-invalid` error on the config file.

**Access is enforced by what the server offers.** The editor, not okfit, applies an
edit, so the server cannot refuse a write. It withholds every code action and quick fix
in a read-only bundle (a client that supports disabled actions gets one naming why) and
re-checks every command: a command into a read-only bundle, or into a file no bundle of
the set contains, fails with a typed refusal carrying the bundle names to choose from.
This replaces the earlier note that access was not enforced in the editor.

**Mounted text is another repository's content.** A message, name or path from a
bundle that is not the project's own is cut to one plain line (no escapes, no bidi or
tag characters, no line breaks) before it is published, and the hover, which is rendered
as Markdown, has its Markdown escaped (the colon included, so no bare URL autolinks), so
a mounted concept cannot paint or inject into the editor.

**A refused checkout is a finding on its bundle.** When the git config of a
checkout okfit manages names a key it will not run git under (`core.fsmonitor`), no program it
names runs, and its bundle carries one `bundle-config-invalid` error finding on its root
`index.md`, always an error whatever the lint is set to (the same finding `runSet`
reports). The session stays; the next revalidate that succeeds clears it.

## Alternatives rejected

- **One session for the whole set, with qualified concept ids.** Two ways to name one
  concept let two answers disagree, and a reference name is chosen by each bundle, not
  by the set.
- **A session per workspace folder only, mounted bundles reached through references.**
  A file opened in a mounted bundle would still get no diagnostics and no actions.
- **Refusing every edit server-side.** The server writes nothing; the client applies
  edits, so the guard has to be what the server offers and re-checks.
- **Renaming a concept across bundles from the editor (#723).** The language server gets no
  cross-bundle rename; moving a concept is `okfit mv`, which rewrites the references in the
  other writable bundles too.

## Cost

Measured once, on one machine, with the server driven in process over the language
server's `mounted-set` test fixture (an own bundle and two mounted ones, one of which
declares three `[references]` into the other). The probe opened a file of that bundle, then
sent 20 saves (full revalidates) and 20 changes (edit revalidates) of it, timing each from
the notification to the matching `okfit/bundleChanged`, so every figure includes the 10 ms
debounce. The table gives the median of 20; the second row is the same bundle with its
`[references]` removed:

| Bundle's config | Full revalidate | Edit revalidate |
| --- | --- | --- |
| With `[references]` (three) | 56.8 ms | 19.0 ms |
| Without `[references]` | 23.3 ms | 16.2 ms |

A full revalidate pays about 33 ms to load the set for its reference context; an edit
revalidate pays about 3 ms, since it reuses it. A set with no references costs the same
as before.
