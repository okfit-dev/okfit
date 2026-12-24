---
"@okfit/ai-plugins": minor
---

## Features

* The `okf-finalize` skill says what to do when a submit is refused as `change-incomplete`: show the user the files, and use `--confirm-removed` only on the user's answer.

## Bug Fixes

* The session-start hook names the backup files that settle kept. It used to give a count or nothing, although no later run may name them.
* The settle monitor reports work for the user when okfit knows no pull request number. It used to drop such a row without a word.
