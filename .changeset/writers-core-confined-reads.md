---
"@okfit/core": minor
---

## Features

### A confined read refuses a file whose real location is outside the root (Linux)

Every file okfit reads under a bundle is confined to the bundle root, so a symbolic link cannot lead a read outside it. `@okfit/core` already refused a link it could see. On Linux it now also asks the open file where it really is, and refuses it as `outside` when that place is not under the root. This closes a race in which a directory above the file is swapped for a link between the checks and the read.

The same read is now used for every file `Bundle.load` reads, with the bundle's real root worked out once per load instead of once per file.

### `readConfinedPrefix` reads at most the first bytes of a file

`readConfinedPrefix(root, target, maxBytes, options?)` is a confined read that never holds more than `maxBytes` of the file in memory, and answers `{ bytes, size }`: the bytes read and the file's whole size. It refuses a link exactly as `readConfinedBytes` does, with the same `ConfinementError` reasons (`outside`, `unresolvable`, `changed`).

`readConfinedBytes` and `readConfinedString` take an optional third parameter, `{ realRoot? }`. A caller that reads many files under one root passes the root's real path once and does not pay for resolving it on every read.

## Bug Fixes

* On Linux, on a case-insensitive mount, a root spelled in a different letter case than it has on disk refuses every file under it as `outside`, because the open file's real path no longer matches the root as written. Spell the root as it is on disk. Other platforms are not affected.
* Not closed: where the platform does not report an open file's real path (macOS, Windows, a container without `/proc`), a directory swapped for a link above the file during a read can still redirect that read. A file swapped for a link at the file itself is refused on every platform.
