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
  - resource: ../../packages/core/src/internal/checks/markdown.ts
    title: Which fixes of the markdown rules are safe.
  - resource: ../../packages/core/src/internal/checks/hardWrap.ts
    title: When the lines of a paragraph are joined.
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
  at: 2026-12-24T17:44:39Z
x-okfit-integrity:
  generated:
    body: 71b85776e008e43e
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
unseen. It also leaves what a code block or code span holds as it is. Any other is a suggestion that only a person picks:
the insert of a missing section is one, since the section it writes is empty.

**Most markdown rules have a safe fix, and these have a suggestion.** The safe rules are a list in the check, so a rule the
kit adds later is a suggestion until someone has looked at it.

| Rules (`markdown/<alias>`) | Why it is a suggestion |
| --- | --- |
| `link-image-reference-definitions`, `no-trailing-punctuation` | It deletes text. |
| `proper-names` | It rewrites words, in code too, and a name can be an ordinary word elsewhere. |
| `no-reversed-links`, `no-missing-space-atx`, `no-missing-space-closed-atx`, `no-space-in-emphasis` | It makes a link, a heading or emphasis of text that may have meant itself: `f(x)[0]`, `#tag`, `C#`, `2 * 3 * 4`. |
| `link-fragments`, `link-image-style` | It changes where a link points, or drops its title or text. |
| `commands-show-output`, `no-space-in-code` | It changes what code holds. |
| `ol-prefix` | It renumbers, and a sentence may name a step by its number. |
| `ul-style`, `list-indent`, `ul-indent`, `list-marker-space` | A new marker can join two lists, and a moved item can lose what was under it or make code of it. |
| `emphasis-style`, `strong-style` | A new marker can join one beside it: `_*a*_` becomes `**a**`, which is strong. |
| `no-hard-tabs`, in code, in HTML and before the text of a line | The tab is part of the code, or decides what the line belongs to. |
| Any rule whose edit starts or ends inside code, HTML or a hard line break | White space counts there: `no-trailing-spaces` would take a line break out. |

**`hard-wrapped-paragraph` has a safe fix or none.** It joins the lines of a paragraph with one space each. A missing fix costs little and a changed meaning does not, so the finding comes without one wherever something known tells the lines apart. The fix is all of a paragraph or nothing, and one paragraph without a fix takes none from the others. No list of this kind is complete, so the fix is safe against what is named here, not against every renderer. There is no fix:

- where the joined file no longer parses to the same document, as when an HTML tag or a link title spans the lines, or a `- [ ]` alone on its line would become a task;
- where the paragraph holds an HTML comment, or a `disable-next-line` comment of okfit or markdownlint speaks of one of its lines, since a join would move text into or out of the comment's reach;
- in a list item, a block quote or a footnote, where a line starts with what GitHub or markdown-it take for a new block and okfit's parser does not: an HTML tag, a list marker, a heading, a rule, a quote mark or a code fence;
- directly under a table, a definition or a heading underlined with `=` or `-`, and where a line could be the second one of a table;
- inside `<pre>`, `<textarea>` and the like, whose line breaks are shown;
- where white space beside the line break belongs to a code span, or is not a space or a tab;
- where a line starts with `$$`, or a line of the paragraph defines a term (`: What it is`);
- beside a script that writes no spaces between words (Chinese, Japanese, Thai and others), where a space would be one the author did not write.

**A fix from a profile's check is untrusted, as its message is.** The engine cleans its title and its text where it
admits the finding. A fix that is ill formed (an offset outside the text, two edits that overlap, a wrong type) is
dropped and the finding stays. So is one that starts or ends an edit inside a character or a CRLF, and one that throws
when it is read. The `markdown` group belongs to the kit's rules, so a profile's fix never joins it.

**One planner, in rounds.** `planFixes` is pure over texts and a function that checks them again. In each round the
`markdown` group is put together by the kit's own rule for its fixes, and the others in the order of the report, each taken
whole or skipped when it meets one already taken. The texts are then checked again, so the loser is judged over what the
winner left. Within one fix the inserts at one place come first, in their order, and a replacement there last, in the plan
and in an editor's edits alike. It stops when a round changes nothing, or after ten rounds. A file that was still changing
then is not written, since its text is only one step of a loop: it is refused, and the files that settled are written.

**One writer.** Each file is written atomically, inside the bundle root, never through a link, and only while it still
holds the text the plan was made from. A file that fails one of these, that cannot be read by then or that is not UTF-8 is
reported and the others are written. A write that fails names the
files already written, and nothing is rolled back. The migration fixes use the same writer. A read-only bundle is refused
before the plan, except for a dry run.

**Outside the bundles.** A file of [the repository scope](repository-scope.md) is planned and written the same way, confined to the
project root instead of a bundle's.

**A lint fix is an ordinary edit.** It leaves `generated`, `verified` and every recorded digest as they are, and names the
concepts whose verification it ended. A profile's check could give a fix for any part of a file, so one that would change `verified`, `generated` or a recorded digest is refused, whatever it calls itself. Joining the lines of a verified concept is such an edit too: its rendered text is the same, its body is not, so it reads as changed until a human verifies it again. This is unlike the [migration fixes](migration-is-a-report.md), which record the body
digest again.

**The front ends only choose.** `okfit lint --fix` applies the safe fixes and reports what remains. The language server
offers the fix of each finding, safe or not, and `source.fixAll.okfit` for all the safe ones. It asks for them over the
buffer it holds (`Engine.fixesIn`), so an edit is never older than the buffer version it is sent with. The engine answers
nothing for a file the bundle does not load or for a link, so the server needs no rule of its own. A new file that is open
and not saved yet may have no fixes until the bundle is read again.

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

- **Finding out whether a fix is safe by parsing the text before and after it.** Fixes that are safe one by one can change
  the document together, and it would parse a file again for each rule. The property test of the check does this instead,
  over all the safe fixes of a random document at once.

## Consequences

- A fix that a comment, a level or a changed text took away is simply not there, in every front end, with no code for it.
- The language server recomputes only checks that run on an edit. A fix from any other check is offered while the buffer
  is the text that check ran over.
- The MCP server applies the safe ones with [a tool of their own](mcp-writes-only-safe-fixes.md), `apply_lint_fixes`, through the same planner and writer.
