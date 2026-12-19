---
"@okfit/core": minor
---

## Features

* `DiagnosticRange.fromIndex(index, offset, length)` builds a range from a line index you already hold, so many ranges over one text share a single scan. It takes the kit's structural `SourceIndex`, so an index from another installed copy of `@effected/source` type-checks.
* `DiagnosticRange.fromDocument(document, offset, length)` builds a range through a parsed document's own line index, the call for any check that holds a `MarkdownDocument` and builds many ranges over it.

Both answer exactly what `DiagnosticRange.fromOffset` answers over the same text, and `fromOffset` is unchanged.

## Performance

* Every range core reports for a parsed document (concept diagnostics, frontmatter diagnostics, reserved-file diagnostics and entries, and link-graph edge positions) is now built from the document's one line index instead of rescanning the text for each range. The ranges themselves are unchanged. Parsing a large `log.md` dropped from about 49 ms to about 10 ms of CPU in our measurement.
