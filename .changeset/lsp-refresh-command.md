---
"@okfit/lsp": minor
---

## Features

* The `okfit.lsp.refresh` command takes the same arguments and gives the same answer as `okfit.lsp.revalidate` (`{ roots }`), and runs the same full revalidate with a refresh request. Every check that reads outside the bundle, git history for one, the disk for another, runs again against fresh answers, whatever its refresh policy says, for that revalidate only. An edit-tier revalidate leaves the request for the next full one.

## Maintenance

* The window's engine is built with `disabledChecks` holding `untracked` and `config-local-tracked`, in place of `untracked: false`. The two checks that ask git are still left to `okfit validate`, and the diagnostics a keystroke or a save publishes are unchanged.
