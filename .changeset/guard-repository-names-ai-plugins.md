---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The profile-code grant guard no longer refuses a `gh` command that names a repository called `okfit` beside a shell variable, such as `gh pr create --repo okfit-dev/okfit --title "$TITLE"`, or a `git -C` command run in a directory called `okfit`
