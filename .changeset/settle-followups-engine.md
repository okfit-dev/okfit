---
"@okfit/engine": patch
---

## Bug Fixes

* `submitCheckouts` no longer reuses the remote branch of a closed or merged pull request: the change goes to the next numbered branch, and nothing remote is deleted
* The next submit, or the next settle that works on a pull request in flight, removes the `okfit-submit/<topic>` branch and temporary worktree a killed run left, so the topic is no longer blocked with `branch-exists`
* A settle push whose acknowledgement is lost is recognised as pushed when the remote answers again within a few seconds
* `SubmitGitHub.headChecks` no longer hides a defect as "no failed checks"
* A git failure while reading an in-flight commit is reported as a failure, no longer as advice to `--drop` that entry
* The `unsettled` refusal names the step that failed, without its raw message

## Features

* `SettleDropRefusalCode` is exported: the two refusals `--drop` can get
