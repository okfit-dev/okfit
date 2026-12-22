---
"@okfit/engine": patch
---

## Bug Fixes

* `settleCheckouts` finishes a checkout move that stopped between two record writes, instead of reporting it unfinished on every run
* A local commit a killed submit or update made and did not record is recorded by the next settle, so no later move loses it
* Conflict markers settle writes are always listed in the record, also when the run is killed right after, and an index such a run left unmerged is reset by the next one
* A listed link or a file past the read cap that holds no conflict no longer refuses every submit
* A foreground `settleCheckouts` names in `leftover`, also with nothing in flight, a backup whose move stopped or that an update kept, while the working tree does not show its edits
* A foreground `settleCheckouts` puts a recorded local commit back when neither `HEAD` nor `okf/local` holds it any more
* A submit no longer builds on a commit on `okf/local` that okfit did not record
* An in-flight entry is acted on only when its local commit is in the checkout's history or is one okfit made for it; otherwise it is reported and `--drop` is offered
* Dropping an entry works when its commit cannot be read: the patch comes from the pushed commit, and when that cannot be read either the outcome carries `unsaved`; `from` names the commit the patch was read from when nothing shows okfit made it
* A retired commit whose entry is gone no longer blocks a checkout for good: it leaves the record when the checkout does not hold it, and `drop` takes it out when it does
* A worktree or side branch left by a killed settle is removed before the next move; a commit of the user's on that branch refuses the move instead
* A listed conflict path that leads out of the checkout no longer refuses a submit when git does not track it and no entry waits for its resolution; `SubmitSettled.outside` names it
