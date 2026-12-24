---
"@okfit/engine": minor
---

## Features

* A profile's code module is read again after it is imported. When it no longer holds the text that was read before, or cannot be read, the profile's code is held with the new `HeldReason` `changed-while-loading`, none of its checks runs, and a `profile-unloadable` finding says that the file changed while it was loading and that code from it has already run.
* `HeldReason` has a new member, so an exhaustive match over it needs a case.
