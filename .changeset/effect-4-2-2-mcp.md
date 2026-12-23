---
"@okfit/mcp": patch
---

## Bug Fixes

* The server exits 1 when it can no longer write to stdout. It exited 0 or kept running.
* A line on stdin that is not valid UTF-8 is answered with a `-32700` parse error. It was read with replacement characters and served.
* A request whose `id` is not a string or a safe integer, or that lacks `"jsonrpc": "2.0"`, is answered `-32600`. It was served.

## Maintenance

* Runs on Effect 4.2.2.
