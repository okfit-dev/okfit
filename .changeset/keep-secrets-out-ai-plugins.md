---
"@okfit/ai-plugins": minor
---

## Features

* A write that leaves a secret in a bundle file is blocked where the scanner runs. The message names the file, the line and the rule, never the value. A concept written by a shell command is not covered.
* At session start the agent is told when secrets are not checked in the project, and why.
* The new `okf-security` skill says what to write instead of a credential or a person's details, what to do on finding one, and what no scanner finds.
