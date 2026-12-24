---
"@okfit/core": minor
---

## Breaking Changes

* `ConfinementError` gains the reason `not-regular`. `readConfinedBytes`, `readConfinedPrefix` and `readConfinedString` fail with it for a FIFO, a socket or a device, which they no longer open.

## Features

* `notRegularFile` gives the one wording for a path that is not a regular file.

## Bug Fixes

* `Bundle.load` reports a FIFO, a socket or a device at a `.md` path as `walk-unreadable`, itself or behind a link inside the bundle, and as `symlink-escape` behind a link that leaves it. Such a file used to be left out without a word. An `index.md` like that is not also reported as missing.
