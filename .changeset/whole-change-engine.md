---
"@okfit/engine": minor
---

## Breaking Changes

* An update of a marked pull request is refused as `change-incomplete` when the checkout lacks a part of what the pull request changes. Nothing is pushed. The same update used to go out and take that part out of the pull request without a word.
* `InFlightFile` gains an optional `carried`, `InFlightEntry` an optional `replaced`, `SettleOutcome` gains `Restored`, `SubmitRefusalCode` gains `change-incomplete`, and `SettleDropRefusalCode` gains `restore-needs-foreground` and `restore-needs-one-checkout`.

## Features

* `SettleOptions.restore` puts back into the working files what a marked pull request changes and they lack. It keeps every edit already there.
* `SubmitOptions.confirmRemoved` lets the listed changes leave the pull request. `Updated.removed` names every file it happened to.

## Bug Fixes

* A checkout move that is stopped between its switch and the edits it puts back is finished by the next foreground settle or submit, which reports the files as `putBack`. The edits used to stay in a backup file only.
* An update that finds new conflicts with the followed branch and cannot move the checkout to show them gives the reason and what to do about it. It used to say only "submit again", which never helped.
* A checkout move that carries an edited symbolic link no longer reports it as `unapplied`, with a backup, when the link is back as it was.
* An update, a restore or a withdraw that needs a pushed commit git no longer has, and whose branch is gone too, fails as `pushed-commit-gone` and names the drop that goes on from there. It used to repeat git's own error.
