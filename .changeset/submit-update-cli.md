---
"@okfit/cli": patch
---

## Features

* `okfit bundles submit --title` also renames the pull request it updates, with `title_kept` in JSON when GitHub did not confirm it
* An update that left the checkout as it is has a `remediation` in JSON: the settle that finishes the move, or, after a resolved conflict, that the submitted edits stay working changes until the pull request is merged
* `okfit bundles submit` names the commits when a marked pull request has nothing to push because its change was committed by hand, and how to take them back as edits
* `okfit bundles submit` names `okfit bundles settle <checkout> --drop <topic>` as the user's call when a marked pull request has nothing to push
* `okfit bundles settle` prints the topic a backup belongs to
* `okfit bundles submit` lists the generated files its settle step replaced (`settled.overwritten_generated`)

## Bug Fixes

* The `in-merge-queue` hint of `okfit bundles submit` says to submit again once the pull request leaves the queue, not once it merges
