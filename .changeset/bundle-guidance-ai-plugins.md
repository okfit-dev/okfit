---
"@okfit/ai-plugins": minor
---

## Features

* In a project with several bundles, the authoring skill and both agents choose the bundle for a new concept by what it is about, name the one they chose, and say what to do when the right bundle is read-only or not mounted.
* The `okf-context` skill covers `AGENTS.md` as well as `CLAUDE.md`. It says which links load a file and which only point at it, what to link in a mounted bundle, and what a missing mount means. Its pointer search finds more spellings and skips mounted submodules.
* The `okf-finalize` skill says what to do when a submitted change waits for a person or a merge queue rejects it.
* The authoring skill reads the sections a type requires from the project's own vocabulary.
* `okf-config` and `okf-context` cover `private = true` and the lint that reports a public file naming a private bundle's concept.
