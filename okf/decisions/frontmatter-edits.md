---
type: Decision
title: Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions
description: "@okfit/engine's edits/FrontmatterEdits.ts exposes the verify/locate.ts and verify/splice.ts splice machinery as a public, Context-free facade so @okfit/lsp's code actions and commands can compute the same byte-range edits okfit verify performs, instead of the splice modules staying CLI-private."
tags:
  - architecture
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
verified:
  - by: human:spencer
    at: 2026-09-24T00:30:18Z
  - by: human:spencer
    at: 2026-10-11T22:01:13Z
  - by: human:spencer
    at: 2026-11-26T03:32:39Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
x-okfit-integrity:
  generated:
    body: 60f5f0b83181c455
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: fb7631f63a3d1489
---

# Frontmatter splices are a shared engine surface for the CLI's verify and the language server's actions

## Context

`okfit verify` edits frontmatter by textual splice, never by
re-serialization: it parses with the kit's YAML document model, locates the
top-level `verified` pair or its absence, and applies one offset-range edit
to the original bytes, so every byte outside the range is identical to the
input. Whole-block re-serialization through the `Concept` codec was
rejected because that codec is decode-only and would reformat flow
mappings, lists, and quoting elsewhere in the block, and the kit's
`YamlFormat.modify` rewrites scalar leaves only and renders a structured
`{ by, at }` value as `"[object Object]"`. The splice mirrors the last
entry's style, turns a bare-mapping `verified` into a one-entry list,
appends a block-style key when `verified` is absent, keeps the document's
newline convention and any byte-order mark, fails closed on aliases,
anchors, merge keys, or any shape it does not recognize, and writes by
temp-and-rename. It began CLI-private, because at the time only `okfit
verify` needed it.
LSP roadmap phase 5 added code actions and commands that must offer the
same edits -- `Set status: <status>` and `Mark verified by <actor>` -- from
inside the language server, for a client to apply through
`workspace/applyEdit` rather than `@okfit/engine` writing to disk itself
(`packages/lsp/CLAUDE.md`'s Code actions section). A second, independent
implementation of the same byte-range logic would drift from `okfit
verify`'s splice the first time either changed.

## Decision

Move the splice machinery's public surface into `@okfit/engine` as
`edits/FrontmatterEdits.ts`
(`packages/engine/src/edits/FrontmatterEdits.ts`): a `Context`-free
facade with `FrontmatterEdits.status(source, status)`,
`FrontmatterEdits.verified(source, entry)` and, since #215,
`FrontmatterEdits.verifiedWithStatus(source, entry, status)` -- the
combined write `okfit verify --stable` performs -- each returning
`MarkdownEdit`s at whole-file offsets into `source` as passed, BOM
included. All three reuse `verify/locate.ts`'s `locate`/
`locateTopLevelScalar` and `verify/splice.ts`'s `splice`/
`spliceTopLevelScalar` unchanged, so `FrontmatterEdits.verified`'s output
matches `okfit verify`'s own splice byte for byte -- same locate, same
splice, same `documentNewline` newline choice. `verifiedWithStatus` shares
`verify/splice.ts`'s `orderVerifyEdits` with `okfit verify`'s
`prepareVerify`, so both order and merge an equal-offset `status`/`verified`
insert the same way. A shape the splice does not
recognize fails closed with `UnsupportedFrontmatterError`, never a partial
write, mirroring the splice's fail-closed posture.
`@okfit/lsp`'s `features/edits.ts` wraps this facade
(`statusTextEdits`/`verifiedTextEdits`/`verifiedStableTextEdits`) to convert each edit's offset to
an LSP range and applies it through `workspace/applyEdit`, never writing
to the bundle itself -- the same promise MCP and the language server's
diagnostics already make.

Every `verified` edit also binds the entry: `FrontmatterEdits.verified`
and `verifiedWithStatus` take the content digest of the source as passed and
splice `x-okfit-integrity.verified { by, at, content }` in the same ordered edit
set, through `verify/integrity.ts`'s `locateIntegrity` and
`spliceIntegrityVerified`. A binding replaces any prior one, and only the
`verified` slot of an existing `x-okfit-integrity` block is touched, so the
`generated` digest beside it survives. The key's name is explained in
[okfit's keys carry the x-okfit- prefix](okfit-keys-carry-x-okfit-prefix.md). The binding is described by
[integrity frontmatter](../interfaces/integrity-frontmatter.md) and the
reason for it by [A verification is bound to the content it
covered](verification-binds-content.md). The language server's `Re-verify`
quick fix on `verified-drift` is built on this same edit.

## Alternatives rejected

Keeping the splice modules CLI-private and hand-rolling a second
implementation in `@okfit/lsp` or `@okfit/engine`'s session layer: it
would duplicate `locate`/`splice`'s BOM handling, newline detection, and
shape-recognition fail-closed logic, and the two implementations could
answer differently for the same input the moment one changed without the
other. Having the language server shell out to `okfit verify`: it writes
to disk, which the language server's write-nothing promise forbids, and a
code action's edit must reach the client as a `WorkspaceEdit`, not a
filesystem side effect.

## Consequences

`@okfit/engine`'s public barrel gains `FrontmatterEdits` and
`UnsupportedFrontmatterError`; the splice modules are no longer
CLI-private, though `okfit verify`'s own call sites are unchanged.
`@okfit/lsp`'s code actions, commands and the VS Code extension's `Set
Status…`, `Mark Verified` and `Mark Verified and Stable` commands all
compute edits through this one facade, so a fix to the splice logic benefits every caller at once. The
byte-for-byte fixture corpus (CRLF, a BOM, comments, a real Decision copy)
still exercises the same `locate`/`splice` functions this facade calls, so its
guarantees carry forward unchanged.
