---
"@okfit/core": minor
---

## Features

* `Diagnostic.fix` is an optional `DiagnosticFix`: a title, Markdown edits, whether it is safe, and a group. The markdown rules attach the edit they know, and `shape-section-missing` attaches the insert of the section as a suggestion.
* `ProfileApi` gains `DiagnosticFix`, so a profile's check can offer a fix.
* `MarkdownFixes` puts the fixes of the markdown rules together.
