---
"@okfit/cli": patch
---

## Bug Fixes

* A failing command whose output is over 64 KB prints all of it to a pipe on macOS and Windows. `okfit lint --format json | jq` got a report cut off in the middle, because the process ended before the pipe had taken the rest. Exit codes are unchanged, and a reader that stops early (`| head -1`) ends the command quietly.
