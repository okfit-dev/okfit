---
"@okfit/cli": minor
---

## Bug Fixes

* A FIFO, a socket or a device where okfit reads a file no longer hangs a command. At a `.md` path of a bundle it is the finding `walk-unreadable`; at the config file, or at an index `okfit sync` would write, the command ends with exit `3` and names the file. `--config` therefore no longer accepts a pipe, such as one from `<(...)`.
