---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The session-start text and the `okf-authoring` skill tell an agent to run `okfit sync` after it edits a concept, and never to edit an `index.md` or `log.md` by hand. In trial runs, agents added their new page to these generated files themselves, in the wrong place or the wrong format.
