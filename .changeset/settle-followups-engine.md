---
"@okfit/engine": patch
---

## Bug Fixes

* `submitCheckouts` no longer reuses the remote branch of a closed or merged pull request: the change goes to the next numbered branch, and nothing remote is deleted
* The next submit, or the next settle that works on a pull request in flight, removes the `okfit-submit/<topic>` branch and temporary worktree a killed run left, so the topic is no longer blocked with `branch-exists`. Both stay when a person committed there, or changed or added a file beside okfit's own commit, also once the followed branch holds that commit, and when okfit cannot tell whose an uncommitted file there is; `branch-exists` then says to remove the worktree first
* A leftover temporary worktree on no branch stays when it holds a changed or untracked file, or when its status cannot be read
* A settle push whose acknowledgement is lost is recognised as pushed when the remote answers again within a few seconds
* `SubmitGitHub.headChecks` no longer hides a defect as "no failed checks"
* The reason for an update okfit could not finish says that every invalid or untrusted entry and every commit left behind has to be dropped in the same run
* The `unsettled` refusal names the step that failed, without its raw message

## Features

* `SettleDropRefusalCode` is exported: the two refusals `--drop` can get
