---
"@okfit/mcp": patch
---

## Bug Fixes

* The concept and index resources are read through core's confined read, which on Linux now also refuses a file whose real location is outside the bundle, so a directory swapped for a link above the file during a read cannot redirect it. Where the platform does not report an open file's real path (macOS, Windows), that race can still win.
