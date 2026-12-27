---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The guard that keeps agents from granting profile code reads two more spellings: a grant that a substitution prints and the shell then runs, and one in a code or command string with a variable in it. `source <(…)`, `ssh`, `su`, `fish` and `trap` are covered too.
