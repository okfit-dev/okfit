---
"@okfit/mcp": minor
---

## Features

* `get_concept` and `okf://concept/<id>` replace a secret in the text they return with `<secret masked by okfit>`, so it does not reach an agent's transcript. `get_concept` carries `secrets` (`checked`, `masked`, `reason`), and a resource read adds a note, that say what was masked or why the text was not checked. It needs `@betterleaks/sdk`.
