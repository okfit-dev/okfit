---
"@okfit/engine": minor
---

## Features

* `EngineOptions.configReadLimit` bounds how long one event waits, in all, for the files its folders are resolved from. `EngineOutcome.stalled` names the folders that were not read by then: each keeps its state, or fails when it had none, and a read that ends late changes nothing. `EngineOutcome.overran` names those whose read ran over during this event, not an earlier one. At most three such reads are under way at once. Without the option an event waits as before.
* `EngineOptions.onLateReadEnd` is called when a read that outlasted the limit has ended, so the folders can be asked for again.
* `Engine.present` says which of a list of paths are on disk, within the same limit.
