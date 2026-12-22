---
"@okfit/cli": patch
---

## Features

* `okfit bundles submit --title` also renames the pull request it updates, with `title_kept` in JSON when GitHub did not confirm it
* `okfit bundles submit` names `okfit bundles settle <checkout> --drop <topic>` as the user's call when a marked pull request has nothing to push
* `okfit bundles settle` prints the topic a backup belongs to
* `okfit bundles submit` lists the generated files its settle step replaced (`settled.overwritten_generated`)
