---
"@okfit/engine": minor
---

## Bug Fixes

* The file system of `OkfitPlatform` refuses to read a FIFO, a socket or a device, itself or through a link, with an error that names the file. Opening a FIFO nobody writes to used to block the process until `SIGKILL`.
* `runContext` with `withIndexText` reports an `index.md` that is a FIFO as present and unreadable.
