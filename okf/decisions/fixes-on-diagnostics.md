---
type: Decision
title: A fix travels on its diagnostic, and one planner and one writer apply it
description: 'A diagnostic may carry a fix: a title, text edits, and whether it is safe. Every front end takes fixes from there. The engine plans them in rounds and one guarded writer writes them; lint --fix applies the safe ones and the editor offers all of them.'
status: draft
tags:
  - architecture
  - dx
sources:
  - resource: ../../packages/core/src/DiagnosticFix.ts
    title: The fix a diagnostic carries.
  - resource: ../../packages/engine/src/fixes/plan.ts
    title: The rounds.
  - resource: ../../packages/engine/src/fixes/apply.ts
    title: The plan over a real bundle, and what is written.
  - resource: ../../packages/engine/src/edits/confinedWrite.ts
    title: The one writer.
  - resource: https://github.com/okfit-dev/okfit/issues/733
    title: The ticket.
generated:
  by: okfit/claude-code
  at: 2026-12-23T21:20:36Z
x-okfit-integrity:
  generated:
    body: 735a2828306320d7
---

# A fix travels on its diagnostic, and one planner and one writer apply it

## Context

The kit's markdown rules already know the edit that repairs most of what they find, and okfit dropped it. The one fix the
editor had for a lint, the insert of a missing section, was a query of its own on the engine that only the language server
called. A third place, the OKF migration, had a guarded writer that nothing else could use. A command that fixes lint
findings needed all three to be one thing, and a [profile](../interfaces/profile-contract.md) had no way to offer a fix.

## Decision

**A diagnostic may carry a fix.** `Diagnostic.fix` holds a `title`, `edits` (the kit's `MarkdownEdit`), `safe`, and an
optional `group`. The offsets are over the text the diagnostic's range is over, which never has a byte order mark, and
the edits are of the diagnostic's own file only. A check makes the fix where it makes the finding, so a finding that is
[suppressed](suppressions.md) or `off` takes its fix with it.

**`safe` decides who applies it.** A safe fix changes how a file is written, not what it says, so a command may apply it
unseen. Any other is a suggestion that only a person picks: the insert of a missing section is one, since the section it
writes is empty.

**A fix from a profile's check is untrusted, as its message is.** The engine cleans its title and its text where it
admits the finding. A fix that is ill formed (an offset outside the text, two edits that overlap, a wrong type) is
dropped and the finding stays. The `markdown` group belongs to the kit's rules, so a profile's fix never joins it.

**One planner, in rounds.** `planFixes` is pure over texts and a function that checks them again. In each round the
`markdown` group is put together by the kit's own rule for its fixes, and the others in order of position, each skipped
when it touches one already taken. The texts are then checked again, so the loser is judged over what the winner left. It stops when a
round changes nothing, or after ten rounds, and then says that it did not settle.

**One writer.** Each file is written atomically, inside the bundle root, never through a link, and only while it still
holds the text the plan was made from. A file that fails one of these is reported and the others are written. A write that fails names the
files already written, and nothing is rolled back. The migration fixes use the same writer. A read-only bundle is refused
before the plan, except for a dry run.

**A lint fix is an ordinary edit.** It leaves `generated`, `verified` and every recorded digest as they are, and names the
concepts whose verification it ended. This is unlike the [migration fixes](migration-is-a-report.md), which record the body
digest again.

**The front ends only choose.** `okfit lint --fix` applies the safe fixes and reports what remains. The language server
offers the fix of each finding, safe or not, and `source.fixAll.okfit` for all the safe ones. It asks for them over the
buffer it holds (`Engine.fixesIn`), so an edit is never older than the buffer version it is sent with.

**Reports do not carry fixes.** No JSON envelope, MCP result or published diagnostic holds one: an edit is only good for
the text it was made from.

## Alternatives rejected

- **A fix table keyed by code, in the engine.** The check has the parse and the settings in hand; a table would work them
  out again and could disagree with the finding.
- **A query per kind of fix,** as the section insert had. Each new fix would need an engine query and a feature in the
  server, and the command line would still have none.
- **Fixes in `okfit validate --fix`.** That flag needs `--target` and means the migration; one flag with two meanings would
  write lint fixes in a run asked to migrate.
- **Applying suggestions with a second flag.** Nothing asks for it yet, and an empty section written unseen trades one
  finding for another.

## Consequences

- A fix that a comment, a level or a changed text took away is simply not there, in every front end, with no code for it.
- The language server recomputes only checks that run on an edit. A fix from any other check is offered while the buffer
  is the text that check ran over.
- The MCP server has no tool for these fixes; [its one write tool](mcp-writes-only-safe-fixes.md) stays the migration's.
