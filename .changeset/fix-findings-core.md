---
"@okfit/core": minor
---

## Features

* `Diagnostic.fix` is an optional `DiagnosticFix`: a title, Markdown edits, whether it is safe, and a group. The markdown rules attach the edit they know, as a suggestion where it could change what the document says or its code holds, and `shape-section-missing` attaches the insert of the section as a suggestion.
* `ProfileApi` gains `DiagnosticFix`, so a profile's check can offer a fix.
* `DiagnosticFix.fits`, `ordered` and `applyAll` say whether a fix fits a text and apply its edits.
* `MarkdownFixes` puts the fixes of the markdown rules together.
