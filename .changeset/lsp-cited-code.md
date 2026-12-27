---
"@okfit/lsp": minor
---

## Features

* A cited file that changed since a human verified the concept shows at the value that cites it, and in the hover. `Re-verify as` is offered on it.
* A checkout okfit submits from that has work left over is reported as `checkout-unsettled` (`warn`): a move that did not finish, a pull request that needs a person, or a record okfit cannot read. The message names the command to run next. It clears in the editor once `okfit bundles settle` has finished.
