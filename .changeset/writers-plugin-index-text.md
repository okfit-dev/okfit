---
"@okfit/ai-plugins": patch
---

## Bug Fixes

* The session-start hook no longer opens the bundle's `index.md` itself. It asks the CLI for the text with `okfit context --trust --index-text`, which reads it confined to the bundle, so an `index.md` that is a link leaving the bundle is not followed.
* The hook prints "could not be read" for an index that exists but cannot be read, where it used to treat it as missing.
* A large `index.md` no longer makes the hook drop the bundle's types, tags and checkouts from its orientation.
* With an older `okfit` CLI that does not know `--index-text`, the hook retries once without the flag, which costs one extra spawn, and falls back to reading the file itself, as before. It does that only when the CLI exited 64 and printed nothing, or printed the `UnrecognizedOption` error: a current CLI that fails for another reason, or reports the index unreadable, gets the "could not be read" line and the hook never opens the path.

## Other

### What is not closed

* The fallback for an older CLI reads `index.md` the way the hook always did, following a link. That read is reached only by a CLI that rejected `--index-text`, which is a CLI old enough to have no confined read to offer.
