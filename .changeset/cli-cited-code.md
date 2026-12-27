---
"@okfit/cli": minor
---

## Features

* `okfit verify` records a digest of each code file a concept cites, and says which ones it could not record. When such a file changes later, `okfit validate` reports `resource-changed` at `info`.
* `okfit query list --code-changed` lists those concepts, `query get` names the changed files, `context --trust` counts them, and the pickers mark them `code changed`. `okfit verify --all` leaves them out, so nobody confirms unread code in bulk.
* `okfit verify <id>` shows what changed in the cited code and asks before it verifies the concept again. The picker shows the same patches beside the list. When that code changes after it was shown, nothing is written.
* A checkout okfit submits from that has work left over is reported as `checkout-unsettled` (`warn`): a move that did not finish, a pull request that needs a person, or a record okfit cannot read. The message names the command to run next.
