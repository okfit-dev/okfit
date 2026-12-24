---
"@okfit/engine": minor
---

## Breaking Changes

* `InFlightEntry` gains `attemptedCommit`: the commit settle last tried to push for the entry. A record written without it still reads.

## Bug Fixes

* `settleCheckouts` recognises its own push when the answer to it was lost and the branch could not be read for a while. The next run used to take the commit for someone else's and left the pull request to a person.
* `SubmitGitHub.headChecks` also counts the checks that only classic branch protection requires. It used to see those of rulesets alone, so settle kept waiting on a pull request whose required check had failed.
