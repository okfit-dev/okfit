---
type: Decision
title: A refused link is classified by the file's whole real path
description: When a write is refused because a link stands at the file or below the root, okfit words the refusal from where the file's whole real path lands (classifyLink), not from where the first refusing link leads, because a link to a directory inside the bundle can hold a nested link that leaves it.
tags:
  - architecture
  - security
sources:
  - resource: ../../packages/engine/src/confinement.ts
    title: classifyLink and LinkClassification.
  - resource: ../../packages/engine/src/migrate/fix.ts
    title: The migration planner's three refusal texts, worded from the classification.
  - resource: ../../packages/lsp/src/features/commands.ts
    title: The language server's re-read refusal texts.
  - resource: ../../packages/engine/src/sync/write.ts
    title: writeConfined and readConfined, which read the kind off the refusal itself.
  - resource: ../../packages/engine/__test__/linkLeadsParity.test.ts
    title: The kit's linkLeads against classifyLink, case by case, and the two differences.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
status: stable
x-okfit-integrity:
  generated:
    body: a2b7cf457c8a0285
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: dfcdfac3cc2e4082
    resources:
      '../../packages/engine/src/confinement.ts': b1b04cc5560c5234
      '../../packages/engine/src/migrate/fix.ts': c7b85cf1d4bf2feb
      '../../packages/lsp/src/features/commands.ts': 5e35f6010cdbedde
      '../../packages/engine/src/sync/write.ts': 6b05b962a5d501d2
      '../../packages/engine/__test__/linkLeadsParity.test.ts': 1749e1cf75b7365a
verified:
  - by: human:spencer
    at: 2026-12-23T07:54:14Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A refused link is classified by the file's whole real path

## Context

A write confined to a bundle root is refused when a link stands at the file or at
a directory below the root (`AtomicFile.checkConfined` decides whether). The
refusal has to tell the user what kind of link it was: a link that stays inside
the bundle (an alias), one that leaves it, or none any more because the file
changed under the read. Classifying by where the first refusing link leads gets
the nested case wrong: a link to a directory inside the bundle that itself holds
a link out refuses at the first link, whose target is inside, while the file
really leaves the bundle.

## Decision

`classifyLink(root, file)` asks the kit whether a write is confined (one `AtomicFile.checkConfined` call), and when it
is refused classifies by **the file's full real path**, which the refusal itself judges (`linkLeads`) and locates
(`resolved`, else `wouldResolve`, links resolved at every level):

- **Confined**: no link at the file or below the root, so the write is not
  refused (the file may have changed since, or vanished).
- **Inside**: a link refuses the write and the file's full real location stays
  under the root; the classification carries that root-relative location so the
  refusal can say where the link leads.
- **Outside**: a link refuses the write and the full real location leaves the
  root, or cannot be resolved (a dangling link, a link loop, a dangling link whose text leads back to itself).
  Containment that cannot be proved is a link out.

The migration planner words three distinct refusals from it: an in-bundle link
(the alias text, not escaped), a link out or a dangling one (links-out, escaped),
and no link now (the file changed while it was read, try again, not escaped). The
language server's re-read gives the same three texts.

## The kit's own answer

`classifyLink` is the kit's own answer, taken as it is: the `linkLeads` (`inside` or `outside`), `resolved` and
`wouldResolve` that `AtomicFile.checkConfined` puts on a refusal, judged on the file's whole real path against the root's
real path. It asks the kit once and nothing a second time. After a refusal, `writeConfined`, `readConfined` and
`readOptionalOrSkip` read the refusal's `linkLeads` and do not ask again. `classifyLink` and `linkedAt` serve the callers
that classify before any kit operation has refused anything (the sync and verify pre-checks, `okfit init`, `mv`'s
directory check), and the refusals that name where an alias leads (the migration planner, `mv`, the language server):
the location is `resolved`, else `wouldResolve`, on the same refusal.

A link loop, and a dangling link whose text leads back to itself (`alias -> missing/../alias`), are a link out
(`Outside`, `symlink-escape`) on every route. They are not a failure: okfit's own classifier used to fail with the
`PlatformError` of the loop, and for the self-leading dangling link with its `NotFound`, which a pre-check surfaced as a
failed command. The kit once walked the second shape for ever; since its fix it answers `outside`, and
`linkLeadsParity.test.ts` holds both shapes through a write, a confined read, `checkConfined`, `classifyLink`,
`linkedAt`, the sync read, `escapesRoot` and core's `readConfinedBytes`, each under a test timeout so a hang fails fast.

`linkLeadsParity.test.ts` holds the kit and `classifyLink` to the same answer over every link shape okfit tests (a link in
or out at the file or at a directory, dangling links, a link loop, a link to the root itself, a link to a directory that
holds a link out, a missing file under a link, and a link swapped in after the check). One difference is known and
pinned: a path that is no link and lies outside the root (`../x`, a sibling, the root itself) is `Outside` for
`classifyLink`, while the kit refuses it as `outside` with no `linkLeads`, which okfit words as `symlink-escape`. No
caller passes one.

## Alternatives rejected

Classifying by the first refusing entry's target, as the planner first did, calls
the nested case an alias and would write through it. Collapsing the three
refusals into one text would lose the one the user can fix by trying again.

Using the refusal's answer means a link that was swapped away again before the answer was read is still reported as
the link it was (`symlinked` or `symlink-escape`), where asking again could find nothing and say `changed-during-read`.

## Consequences

A directory whose name merely starts with `..` is no longer read as a link out.
The language server's refusal still decides containment with `classifyLink`
rather than the refusal's own target. A race between the check and the rename
remains, because the filesystem names files by path (see [The MCP server writes
through one tool, and only the two safe migration
fixes](mcp-writes-only-safe-fixes.md)).
