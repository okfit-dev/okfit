---
"@okfit/lsp": minor
---

## Breaking Changes

### `sourceTextOf` is removed

`sourceTextOf(bundle, file)` is no longer exported. Nothing in the package called it any more, and it returned the text only so callers could rescan it for line starts.

**Migration:** read a concept's text from its loaded document, `bundle.concepts.get(id)?.document.source`, or call the new `sourceIndexOf(bundle, file)` when what you want is the concept's line index.

## Features

* `sourceIndexOf(bundle, file)` returns the line index of the concept at a bundle-relative path: the loaded document's own, built once by its parse. It answers `undefined` when the path is not a concept id or not in the bundle.
* `toLspRange`, `toLspLocation` and `toLspDiagnostic` accept a `SourceIndex` as well as the file's text. Pass a line index wherever you convert more than one range over one file; a string is rescanned on every call, as before.

## Performance

* Diagnostics, document links, definitions, references, inlay hints and hover convert their ranges through the loaded document's line index, and a batch of code-action edits shares one index over the buffer instead of rescanning it per edit. The positions sent to the editor are identical.
