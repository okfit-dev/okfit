---
type: Limitation
title: okfit mv does not follow a relative path into another bundle from frontmatter
description: okfit mv rewrites the named references and body links that other writable bundles hold to the moved concept, but a path field that names it by a relative path into a sibling bundle is neither rewritten nor listed.
x-okfit-bounds: ../interfaces/cli-commands.md
tags:
  - dx
sources:
  - resource: ../../packages/engine/src/move/references.ts
    title: The rewrite enumerates one bundle's own fields and links.
  - resource: ../../packages/engine/src/move/across.ts
    title: The plan for the other bundles reads a frontmatter value as a named reference only.
  - resource: ../../packages/cli/src/commands/mv.ts
    title: mv resolves the holding bundle and keeps the move inside it.
generated:
  by: okfit/claude-code
  at: 2026-12-22T07:42:47Z
status: draft
x-okfit-integrity:
  generated:
    body: 97dee55dd0fd8981
---

# okfit mv does not follow a relative path into another bundle from frontmatter

## Condition

A concept is moved with `okfit mv` while a path field of a concept in a sibling bundle
of the same knowledge repository names it by a relative path (`resource: ../kb/x.md`),
not by a named reference (`resource: kb:x.md`).

Four smaller cases fall in the same gap:

- a bundle's named reference to one of its own concepts;
- a link in another bundle's `index.md` or `log.md`;
- a body link that reaches the concept through a directory link, such as one inside the concept's own bundle
  (`[x](../kb/shortcut/x.md)`, where `kb/shortcut` is a symbolic link to `kb/decisions`) or one beside it
  (`[x](../kblink/decisions/x.md)`, where `kblink` is a symbolic link to `kb`); the named form
  (`kb:shortcut/x.md`) is listed, with the reason `symlinked`;
- a file added to a bundle after `mv` read it.

## Symptom

`mv` neither rewrites the reference nor lists it among the ones it left, so it still
names the old path. The other body links and named references of writable bundles are
rewritten, or listed with the reason they were left ([okfit CLI](../interfaces/cli-commands.md#okfit-mv)).

## Why it is acceptable, and what would fix it

The named form is the way to point at another bundle ([named
references](../decisions/named-references.md)): write the field as one and `mv` follows it. In
code, the fix is to run the resolver that finds sibling links in a body over the path fields too.
