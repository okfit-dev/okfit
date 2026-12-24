---
"@okfit/mcp": patch
---

## Bug Fixes

* Reading a resource whose file is a FIFO, a socket or a device answers with an error that says so. It used to wait for ever.
