---
"@okfit/engine": minor
---

## Features

* A verification records a digest of each code file the concept cites, under `x-okfit-integrity.verified.resources`. Line endings make no difference. A file in a private checkout is left out unless the bundle is private too.
* The check `cited-code` reports `resource-changed` when one of those files changed. It never counts as drift. A verification from before this release gets no finding until the concept is verified again.
* `citedSignals` gives each concept a `cited` state: `unchanged`, `changed`, `not-checked`, `not-recorded` or `none`.
* A checkout okfit submits from that has work left over is reported as `checkout-unsettled` (`warn`): a move that did not finish, a pull request that needs a person, or a record okfit cannot read. The message names the command to run next.
