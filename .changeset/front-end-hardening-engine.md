---
"@okfit/engine": minor
---

## Features

* `EngineOptions.configReadLimit` bounds how long an event waits for the files one folder's resolution reads. `EngineOutcome.stalled` names the folders that took longer: each keeps its state, or fails when it had none, and a read that ends late changes nothing. Without the option an event waits as before.
