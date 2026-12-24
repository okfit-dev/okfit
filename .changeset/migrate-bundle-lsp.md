---
"@okfit/lsp": minor
---

## Features

* The source action `Apply every safe OKF 0.3 fix in this bundle` (kind `source.okfit.migrate`, command `okfit.lsp.applyMigrationFixes`) makes the two safe migration fixes over a whole bundle as one `workspace/applyEdit`, over the open buffers. It has the guards of `okfit validate --target 0.3 --fix`: nothing for a read-only bundle, no edit to a file that is a link or changed meanwhile, and no version declaration unless every other fix is in the edit. It tells the user what it left out.
* A refused migration quick fix no longer names flags of the command line.
