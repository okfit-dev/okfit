---
type: Decision
title: A comment in a document suppresses lint findings, never conformance ones, and one that suppresses nothing is reported
description: "okfit-disable comments, with codes always named, take lint findings of any family out of a file's report. The runner applies them when it puts the report together, so no check knows of them. A comment that suppressed nothing or cannot suppress is a finding, and an override in the config is the way to silence a code for a path or a kind of file."
status: stable
tags:
  - architecture
  - config
sources:
  - resource: ../../packages/core/src/Suppressions.ts
    title: The comments of a document, and which findings they cover.
  - resource: ../../packages/engine/src/checks/runner.ts
    title: Where a report applies them, and when a code counts as judged.
  - resource: ../../packages/lsp/src/features/suppressEdits.ts
    title: Where the editor writes a comment.
  - resource: ../../packages/engine/__test__/engine/paritySuppressions.int.test.ts
    title: Each form of comment over a bundle, and what is left.
  - resource: https://github.com/okfit-dev/okfit/issues/601
    title: The ticket.
generated:
  by: okfit/claude-code
  at: 2026-12-30T18:44:08Z
x-okfit-integrity:
  generated:
    body: fc5843add4a6ffd2
  verified:
    by: human:spencer
    at: 2026-12-30T19:44:47Z
    content: 7cb9b0c0600660d6
    resources:
      '../../packages/core/src/Suppressions.ts': 1e2b87ff44c1e445
      '../../packages/engine/src/checks/runner.ts': 0e1a2ea6026fd3e2
      '../../packages/lsp/src/features/suppressEdits.ts': 4f33c48b068f7834
      '../../packages/engine/__test__/engine/paritySuppressions.int.test.ts': b56fc80a309b7a01
verified:
  - by: human:spencer
    at: 2026-12-23T18:39:54Z
  - by: human:spencer
    at: 2026-12-30T19:44:47Z
---

# A comment in a document suppresses lint findings, never conformance ones, and one that suppresses nothing is reported

## Context

A lint level is set for a bundle in `[lint]` and for some of its files in `[overrides.<id>]`. Neither says "this one line is
right as it is". The Markdown rules made that common: a long line in a table, a bare URL that is an example. markdownlint has
comments for its own rules, but they reach none of okfit's other codes.

## Decision

**Four comments, on every lint code.** Each is an HTML comment in the body:

```markdown
<!-- okfit-disable-next-line markdown/line-length, broken-links -- the table is generated -->
<!-- okfit-disable markdown/no-inline-html -->
<!-- okfit-enable markdown/no-inline-html -->
<!-- okfit-disable-file markdown/* -->
```

- `okfit-disable-next-line` covers the next line that holds something other than a comment.
- `okfit-disable` covers what follows, up to an `okfit-enable` of the same code or the end of the file.
- `okfit-disable-file` covers the whole file, the frontmatter and findings that name no line included.
- A finding belongs to the file it names and to the line it starts on. One about the bundle names no file, so no comment covers
  it: the config does.
- Codes are written as a report spells them, separated by commas or spaces. `markdown/*` names every code of a namespace. At
  least one is required: a bare `okfit-disable` would also hide what nobody has seen yet. Text after ` -- ` is a reason.
- A comment inside a code block, a code span or the frontmatter is text.

**Never a conformance code.** A file that breaks OKF breaks it for every reader, whatever a comment in it says.

**A comment that does nothing is a finding.** `suppression-unused` reports each named code that suppressed nothing.
`suppression-invalid` reports a comment with no code, a code that is unknown or cannot be suppressed, and a comment whose name
starts with `okfit-disable` or `okfit-enable` and is none of the four. Both default to `warn`, no profile may default them,
and no comment suppresses them, so a comment cannot hide that it is wrong.

**A code is called unused only when it was judged.** Nothing is said of a code that is `off` at the file, or while a check of
it is planned, switched off by the front end, has not run yet, failed or asked git where there is no repository, or while a keystroke holds its findings back, or when
the profile that owns it did not load. The comment may be right about a finding this run could not give. For the same reason a
finding that says a check failed is never suppressed.

**The runner applies the comments, not the checks.** `Facts.Suppressions` is the comments of one file. The runner reads it as
it puts a report together, after every check has answered, so editing a comment reruns only the checks that read the text.
A bundle with no comment takes the path it always took.

**Config is the other half.** `[overrides.<id>.lint]` sets a code to `off` for a path or a kind of file. It is a scope and
not an exception, so it is never called unused; a glob in it that matches nothing is `override-unmatched`.

**markdownlint's comments still work**, applied by the kit for the markdown codes. okfit does not write them and does not
report one that is unused.

**The editor offers two quick fixes** on a lint finding: suppress the code on this line, or in this file. An edit is offered
only when the file, read again with it, holds the comment and keeps every block and every HTML tag it had. None is offered in a
file whose frontmatter never closes, since a comment above it would hide that error. A long line in the middle of a paragraph gets
the whole-file action alone: a comment at the end of the line above would make that line too long.

## Alternatives rejected

- **A comment with no code covers everything.** It would silence codes added later.
- **Each check honors the comments.** Every check, a profile's too, would have to; one that forgot would look like a bug in
  the comment, and none could tell that a comment is unused.
- **Read a suppression from the frontmatter.** It would add a key of okfit's to files other tools read, and could not name a
  line.

## Consequences

- An HTML comment between a heading and its list breaks the shape OKF gives `index.md` and `log.md`, so there a comment goes
  above the first heading and the editor offers only the whole-file one. `okfit sync --index` rewrites `index.md` and drops
  it: an override with `kinds = ["index"]` lasts.
- A comment is content: adding one changes the body, so a verified concept reads as drifted until someone verifies it again.
