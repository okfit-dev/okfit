---
"@okfit/engine": patch
---

## Features

* A submit that updates a pull request applies its title to the new commit and to the pull request; `Updated.titleKept` says when GitHub did not confirm it
* `AlreadyOpen` and `NothingToSubmit` carry `dropTopic` when the submit's own entry still needs resolving and there is nothing to push
* `Updated.editsStay` says that no settle finishes the checkout's move, so the submitted edits stay working changes until the pull request is merged
* `AlreadyOpen.unrecorded` names commits the checkout holds that okfit did not record, on `okf/local` or another branch, and how to keep their change. It is also set when `HEAD` lost the recorded commit of the change and the checkout has, or may have, uncommitted changes
* A backup made while a conflict is resolved has its topic in its file name, and `backupTopic` reads it
* `SubmitSettled` lists `overwrittenGenerated`, the generated files a submit's settle step replaced

## Bug Fixes

* A change that adds a conflict example to a document is no longer refused as `unresolved-conflict` once its real conflict is resolved
* The `checkout-moved` refusal for a lost local commit names the settle that puts it back
* The `checkout-moved` refusal of an update whose local commit the followed branch already holds names the drop, `okfit bundles settle <checkout> --drop <topic>`
* The `checkout-moved` refusal of an update over commits okfit did not record, on `HEAD` or on an `okf/local` the checkout left, names them and a way out: a reset that makes them working edits when `HEAD` holds every recorded commit, else a return to `okf/local`, or a settle that puts the recorded commits back, and then `git cherry-pick -n` for each of the user's commits (an amended one included), so a change to the same lines as a later fix shows as a conflict; what the user removed from okfit's own commit is not brought back as a removal, so the refusal gives the `git diff` that shows it and says to take it out again by hand; when tracked files have uncommitted changes, it first asks for a commit of them, since that way back could undo a deletion without a word, and it does the same when `HEAD` only lost the recorded commit of that change, as after `git reset HEAD~1`; an earlier version okfit made is named apart, to be left out. When okfit has no local commit of the change, the refusal also says that the update replaces the pull request's change with what the files hold, and how to bring that change back; okfit does not check that it was. It no longer says to delete `okf/local` before they are saved
* A checkout move no longer removes a leftover temporary worktree that holds a person's commit or that a person switched to a branch of their own
* The `unresolved-conflict` refusal says what to do when the conflict is resolved and the marker lines left are an example
* A submit no longer says the checkout was left as it is when its move stopped after the switch: it names the settle that lists the backup
* An update that was pushed is `Updated` with `checkoutMoved` false, no longer `Failed`, when the followed branch cannot be read right after
* A submit and its settle step share one GitHub session
