---
"@okfit/engine": patch
---

## Features

* A submit that updates a pull request applies its title to the new commit and to the pull request; `Updated.titleKept` says when GitHub did not confirm it
* `AlreadyOpen` and `NothingToSubmit` carry `dropTopic` when the submit's own entry still needs resolving and there is nothing to push
* A backup made while a conflict is resolved has its topic in its file name, and `backupTopic` reads it
* `SubmitSettled` lists `overwrittenGenerated`, the generated files a submit's settle step replaced

## Bug Fixes

* A change that adds a conflict example to a document is no longer refused as `unresolved-conflict` once its real conflict is resolved
* The `checkout-moved` refusal for a lost local commit names the settle that puts it back
* A submit no longer says the checkout was left as it is when its move stopped after the switch: it names the settle that lists the backup
* A submit and its settle step share one GitHub session
